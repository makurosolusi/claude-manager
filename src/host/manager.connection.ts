import type { ConnApi, ConnEntry, ConnPick, ConnSource, ConnStamp } from "../claude/connections.types.ts";
import { CliError } from "../cli.error.ts";
import { withChatWindow } from "../gateway/gateway.env.ts";
import { routed } from "../gateway/gateway.server.ts";
import { tierOf } from "../gateway/gateway.models.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import { promptWords } from "../attachments/picture.marks.ts";
import { expectOwnerWords } from "../policy/message.lock.ts";
import type { ImageBlock } from "./chat.attachments.ts";
import type { UiEvent } from "./chat.events.ts";
import { avoidWithoutVision, fileCapsStore, readCaps, type CapsStore } from "./connection.caps.ts";
import type { Env, ConnectionsPort } from "./connections.port.ts";
import type { PickOptions } from "../claude/connections.pick.ts";
import type { ManagerRecord, ManagerStatus, TurnError } from "./host.types.ts";
import { RegistryCondense } from "./host.condense.ts";
import type { LiveChild as Live, ModLaunch, TermLive } from "./manager.types.ts";
import { KEPT_WAITS } from "./turn.error.classify.ts";

// The registry layer for the owner's Claude connections. A child gets its connection in its env at spawn and keeps it
// for life, so every spawn picks one here (`connEnv`, stamped on the record as `conn`), and a change reaches a running
// child only by a restart on the same session: after a failure (`resendTurn`, driven by connection.failover.ts) or, for
// an edited list, when the child is quiet (`restartWhenIdle`, ported from the unfinished fix/connection-applies-live).

/** The last user turn written to a manager's child, kept in memory so a failover can send it once more. */
export interface LastTurn {
  uuid: string;
  text: string;
  app: boolean;
  images?: ImageBlock[];
  tail?: TurnTail;
}

/** Settings env names that route or sign requests: one of them in a settings file overrides the picked connection. */
const OVERRIDE_NAMES = new Set(["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"]);
const RESTARTED_TEXT = "Restarted to use the current Claude connection";
/** How long a chat stays off an entry that refused its size. */
const SIZE_REFUSAL_MS = 24 * 60 * 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** The entry's real API type (missing reads as Anthropic). */
const apiOf = (e: ConnEntry): ConnApi => e.api ?? "anthropic";
/** Whether `c`'s child was spawned onto the gateway; stamps from before `routed` existed: only OpenAI type was. */
const stampRouted = (c: ConnStamp): boolean => c.routed ?? c.api === "openai";

/** The 409 a spawn gets when no listed connection is usable now. */
export function noConnectionMessage(waitUntil: string | null, paused = false): string {
  if (paused && !waitUntil) return "no Claude connection is usable (paused or rejected); resume one in Settings › Claude › Connections";
  return waitUntil
    ? `every Claude connection is exhausted until ${waitUntil}; the chat resumes then, or replace a token in Settings › Claude › Connections`
    : "no Claude connection is usable (all rejected); replace a token in Settings › Claude › Connections";
}

/** The code of a `noConnectionError`: what waits for a connection (host.condenser.ts) knows it by this, not by its words. */
export const NO_CONNECTION_CODE = "no-connection";
export const noConnectionError = (waitUntil: string | null, paused = false): CliError =>
  new CliError(noConnectionMessage(waitUntil, paused), 1, "conflict", NO_CONNECTION_CODE);

export abstract class RegistryConnection extends RegistryCondense {
  /** Unset = the base env as is (tests without connections). The host wires the owner's list in (`useConnections`). */
  protected connections: ConnectionsPort | null = null;
  /** Managers whose turns carried images: their spawns prefer a connection that can read them (plan §12.3). */
  protected readonly needsVision = new Set<string>();
  /** The vision caps; the host swaps in its own store (a test one or the host file). */
  protected caps: CapsStore = fileCapsStore();
  private readonly lastTurns = new Map<string, LastTurn>();
  /** Chats waiting to restart once quiet, with the note their chat shows then (unset = the connection note). */
  private readonly pendingRestart = new Map<string, string | undefined>();
  /** Managers spawning for the owner's own message: an exhausted mark never blocks it, the turn is the real call. */
  protected readonly ownerTries = new Set<string>();

  protected abstract ensureLive(rec: ManagerRecord, restored?: boolean): Promise<Live>;
  protected abstract hasTranscript(rec: ManagerRecord): boolean;
  protected abstract spawnTerminal(rec: ManagerRecord, mode: "new" | "resume", mod: ModLaunch | null): TermLive;

  /** Makes every later spawn pick from the owner's connection list. */
  useConnections(port: ConnectionsPort): void {
    this.connections = port;
  }

  /** Makes every later spawn read vision caps from `store` (the host's file, or a test's memory store). */
  useCapsStore(store: CapsStore): void {
    this.caps = store;
  }

  /** Entry ids the next spawn of `rec` avoids: none, unless the chat needs vision and another usable entry can read it. */
  private visionAvoidRec(rec: ManagerRecord): string[] | undefined {
    const port = this.connections;
    if (!port || !this.needsVision.has(rec.id)) return undefined;
    try {
      return avoidWithoutVision(port, readCaps(this.caps, this.log), tierOf(rec.model ?? "opus"), this.now());
    } catch (err) {
      this.log(`manager ${rec.id}: vision avoid check failed, ignoring it: ${msg(err)}`);
      return undefined;
    }
  }

  /** True while a stored choice of an entry still counts: listed with the same token, not a day old. */
  private counts(r: { entry: string; fp: string | null; at: string }): boolean {
    const port = this.connections!;
    return this.now().getTime() - Date.parse(r.at) < SIZE_REFUSAL_MS && port.list().entries.some((e) => e.id === r.entry && port.fp(e) === r.fp);
  }

  /** The entries that refused `rec`'s size and still count. Oldest first. */
  private sizeRefusedRec(rec: ManagerRecord): string[] {
    if (!this.connections || !rec.sizeRefused?.length) return [];
    return rec.sizeRefused.filter((r) => this.counts(r)).map((r) => r.entry);
  }

  /**
   * The one pick for `rec`'s chat, with `o.avoid` and vision on top. While it stays off a refusing entry, the target the
   * failover chose (`ownPick`) goes first, also a refusing one it went back to. Never a stuck chat: with no entry left, the
   * oldest refusals stop counting first, so the latest one stays avoided as long as another entry is usable.
   */
  private chatPick(rec: ManagerRecord, o: PickOptions = {}): ConnPick {
    const port = this.connections!;
    const now = this.now();
    const base = [...(this.visionAvoidRec(rec) ?? []), ...(o.avoid ?? [])];
    let size: string[] = [];
    try {
      size = this.sizeRefusedRec(rec);
      const own = size.length && rec.ownPick && this.counts(rec.ownPick) ? rec.ownPick.entry : null;
      if (own) {
        const others = port.list().entries.filter((e) => e.id !== own).map((e) => e.id);
        const pick = port.pick(now, { ...o, tryExhausted: false, avoid: [...base, ...others] }); // used up: any healthy one goes first
        if (pick.entry?.id === own) return pick;
      }
      while (size.length && !port.pick(now, { ...o, tryExhausted: false, avoid: [...base, ...size] }).entry) size.shift();
    } catch (err) {
      this.log(`manager ${rec.id}: size refusal check failed, ignoring it: ${msg(err)}`);
      size = [];
    }
    return port.pick(now, { ...o, avoid: [...base, ...size] });
  }

  /** `chatPick` for the failover; undefined without a list or such a chat. */
  pickFor(id: string, o?: PickOptions): ConnPick | undefined {
    const rec = this.state.managers.find((m) => m.id === id);
    return this.connections && rec ? this.chatPick(rec, o) : undefined;
  }

  /** The failover chose `entry` for `id` alone; null: it follows the current pick again. */
  notePick(id: string, entry: ConnEntry | null): void {
    const port = this.connections;
    const rec = this.state.managers.find((m) => m.id === id);
    if (!port || !rec || (!entry && !rec.ownPick)) return;
    if (entry) rec.ownPick = { entry: entry.id, fp: port.fp(entry), at: this.now().toISOString() };
    else delete rec.ownPick;
    this.persist();
  }

  /** `entry` refused `id`'s size: this chat alone stays off it, and off every entry on the same token and address. */
  noteSizeRefusal(id: string, entry: ConnEntry): void {
    const port = this.connections;
    const rec = this.state.managers.find((m) => m.id === id);
    if (!port || !rec) return;
    const same = port.list().entries.filter((e) => port.fp(e) === port.fp(entry) && e.baseUrl === entry.baseUrl);
    const at = this.now().toISOString();
    const older = (rec.sizeRefused ?? []).filter((r) => !same.some((e) => e.id === r.entry));
    rec.sizeRefused = [...older, ...same.map((e) => ({ entry: e.id, fp: port.fp(e), at }))];
    this.persist();
  }

  /** True while `id` stays off an entry that refused its size. */
  detoured(id: string): boolean {
    const rec = this.state.managers.find((m) => m.id === id);
    return !!rec && this.sizeRefusedRec(rec).length > 0;
  }

  /** The owner picked a connection: every chat follows it, not a target of its own. `before` (ISO): only targets older than that pick. */
  dropOwnPicks(before?: string): void {
    const old = this.state.managers.filter((m) => m.ownPick && (!before || m.ownPick.at < before));
    for (const rec of old) delete rec.ownPick;
    if (old.length) this.persist();
  }

  /** The owner picked or tested `entryId`: every chat may use it again. `before` (ISO): only refusals older than that pick. */
  forgetSizeRefusals(entryId: string, before?: string): void {
    let changed = false;
    for (const rec of this.state.managers) {
      const gone = (r: { entry: string; at: string }) => r.entry === entryId && (!before || r.at < before);
      if (!rec.sizeRefused?.some(gone)) continue;
      rec.sizeRefused = rec.sizeRefused.filter((r) => !gone(r));
      if (!rec.sizeRefused.length) delete rec.sizeRefused;
      delete rec.ownPick;
      changed = true;
    }
    if (changed) this.persist();
  }

  /** The wiring's answer: the failover still has a send to make for `id`, which later messages wait behind. */
  owesTurn: (id: string) => boolean = () => false;

  /** The condenser's answer: a connection may work again, so what waited for one is looked at now. */
  connectionBack: () => void = () => {};

  /** A connection came back (by itself, by a Test or by the owner's change): messages held for one may go now. */
  pumpLine(): void {
    this.line.pump();
    this.connectionBack();
  }

  /** Whether a spawn of `id` would find a connection now; true without a list. */
  connectionUsable(id: string): boolean {
    const port = this.connections;
    const rec = this.state.managers.find((m) => m.id === id);
    if (!port || !rec || !port.list().entries.length) return true;
    return !!this.chatPick(rec).entry;
  }

  /** Nothing can be sent to `id` now: its child's connection is paused, or it has none and needs a spawn that would find none. */
  connectionHeld(id: string): boolean {
    if (!this.childRunning(id)) return !this.connectionUsable(id);
    const conn = this.state.managers.find((m) => m.id === id)?.conn?.id;
    return !!this.connections?.list().entries.find((e) => e.id === conn)?.paused; // only marked: it may still answer
  }

  /** A chat keeps a message that waits for a connection: worth an early look at exhausted entries (connection.recheck.ts). */
  keptWaiting(): boolean {
    return this.state.managers.some((m) => this.keepsRefused(m.id) && !this.repairOf(m.id)!.gaveUp && !this.connectionUsable(m.id));
  }

  /** Takes the "waits for a connection" line off `id`'s chat, if it stands. No turn ended, so `lastTurnOk` stays. */
  dropWaiting(id: string): void {
    const rec = this.state.managers.find((m) => m.id === id);
    if (rec?.lastError?.message !== KEPT_WAITS) return;
    delete rec.lastError;
    this.setStatus(rec, rec.status, true);
  }

  /** A chat with no child that a pause leaves without any connection: his messages wait in line until one is usable. */
  protected override heldByPause(id: string): boolean {
    if (!this.childRunning(id) && this.owesTurn(id)) return true;
    const port = this.connections;
    const rec = this.state.managers.find((m) => m.id === id);
    if (!port || !rec || this.childRunning(id) || !port.list().entries.some((e) => e.paused)) return false;
    return !this.chatPick(rec, { tryExhausted: true }).entry;
  }

  /** Entry ids a chat must not switch to now (vision caps); the failover merges this with its model blocks. */
  visionAvoid(id: string): string[] {
    const rec = this.state.managers.find((m) => m.id === id);
    if (!rec) return [];
    return this.visionAvoidRec(rec) ?? [];
  }

  /**
   * The child env for `rec`'s next spawn, and `rec.conn` stamped. Only a listed entry is ever used: a base URL, token or
   * API key inherited from the host's own env is dropped (the noc-1 case: an expired shell token outlived the saved one), so
   * an empty list means the Claude login. A settings.json env override (or Bedrock/Vertex from the host env) still wins inside
   * Claude Code, so the stamp says so (`settings:<scope>` / `env`) and health reports it. 409 when no entry is usable now. Read at every spawn: never cached.
   * With it goes the size at which the chat condenses its memory (`withChatWindow`).
   */
  protected connEnv(rec: ManagerRecord, env: Env): Env {
    return withChatWindow(env, this.pickedEnv(rec, env), rec.cwd, (line) => this.log(`manager ${rec.id}: ${line}`));
  }

  private pickedEnv(rec: ManagerRecord, env: Env): Env {
    const at = this.now().toISOString();
    const port = this.connections;
    const stamp = (s: Omit<ConnStamp, "at">) => void (rec.conn = { ...s, at });
    if (!port) {
      stamp({ id: null, name: null, fp: null, source: "env" });
      return env;
    }
    // Honest source: a settings override or Bedrock/Vertex from the host env win over what the list sets.
    const outside = () => this.settingsOverride(rec) ?? (port.cloudRouted(env) ? "env" : null);
    if (!port.list().entries.length) {
      stamp({ id: null, name: null, fp: null, source: outside() ?? "login" });
      return port.bare(env);
    }
    const owner = this.ownerTries.has(rec.id);
    const pick = this.chatPick(rec, owner ? { tryExhausted: true } : {});
    if (!pick.entry) throw noConnectionError(pick.waitUntil, port.list().entries.some((x) => x.paused));
    const e = pick.entry;
    if (owner && port.health(e, this.now()).status === "exhausted") this.log(`manager ${rec.id}: every connection is marked exhausted; trying ${e.name} for the owner's message`);
    stamp({ id: e.id, name: e.name, fp: port.fp(e), source: outside() ?? (e.kind === "login" ? "login" : "list"), ...(apiOf(e) === "openai" ? { api: "openai" as const } : {}), ...(routed(e) ? { routed: true } : {}) });
    const out = port.env(env, e);
    if (routed(e) && out.ANTHROPIC_BASE_URL && rec.conn) rec.conn.gw = out.ANTHROPIC_BASE_URL;
    return out;
  }

  /** `settings:<scope>` of the first settings file that sets a routing variable for `rec`'s project; null when none. */
  private settingsOverride(rec: ManagerRecord): ConnSource | null {
    try {
      const f = this.connections?.settingsEnv(rec.cwd).find((s) => s.names.some((n) => OVERRIDE_NAMES.has(n)));
      return f ? `settings:${f.scope}` : null;
    } catch (err) {
      this.log(`manager ${rec.id}: settings env check failed, assuming no override: ${msg(err)}`);
      return null;
    }
  }

  /** Remembers the turn for a failover resend, then writes it. */
  protected override sendLive(rec: ManagerRecord, live: Live, text: string, uuid: string, app: boolean, images?: ImageBlock[], tail?: TurnTail): void {
    if (this.writingHis && !this.flushing) this.expectWords(rec.id, text); // a kept turn written ahead of his is not his
    super.sendLive(rec, live, text, uuid, app, images, tail);
    if (this.lastTurns.get(rec.id)?.uuid === uuid) return; // a kept message went under it (host.condense.ts), and is remembered
    this.lastTurns.set(rec.id, { uuid, text, app, ...(images ? { images } : {}), ...(tail ? { tail } : {}) });
  }

  protected writingHis = false; // set by delivery around the write of a turn with the owner's own words
  /** `text` goes to the chat with his words: reading it ends the no-order sign (message.lock.ts). Never fails the send. */
  protected expectWords(id: string, text: string): void {
    this.guard(id, "noting his words for the message sign", () => expectOwnerWords(id, promptWords(text, id)));
  }

  /** The turn's text as the prompt hook will see it, where the write changes it (brain, outage or condensing note). */
  protected override recordApp(rec: ManagerRecord, text: string): void {
    if (this.writingHis && !this.flushing) this.expectWords(rec.id, text);
    super.recordApp(rec, text);
  }

  /**
   * True when the next spawn would use another connection than the one `rec`'s child runs on (an owner pick, a replaced
   * token, a removed entry, or an env token while a list exists). A settings override never counts: a restart can't fix it.
   */
  connStale(rec: ManagerRecord): boolean {
    const port = this.connections;
    const c = rec.conn;
    if (!port || !c || c.source.startsWith("settings:")) return false;
    try {
      if (!port.list().entries.length) return c.id !== null;
      const next = this.chatPick(rec).entry;
      return next !== null && (next.id !== c.id || port.fp(next) !== c.fp || apiOf(next) !== (c.api ?? "anthropic") || routed(next) !== stampRouted(c) || (stampRouted(c) && !!c.gw && c.gw !== port.env({}, next).ANTHROPIC_BASE_URL));
    } catch (err) {
      this.log(`manager ${rec.id}: connection check failed, keeping the child: ${msg(err)}`);
      return false;
    }
  }

  /**
   * Records how the last turn ended (persisted and pushed with the record); no write when nothing changed. A good turn
   * with `error` is the automatic retry of a failed one: the error stays, with the retry's good outcome, until the next turn.
   */
  noteTurn(id: string, r: { ok: true; error?: TurnError } | { ok: false; error: TurnError }): void {
    const rec = this.state.managers.find((m) => m.id === id);
    if (!rec || (r.ok && !r.error && rec.lastTurnOk === true && !rec.lastError)) return;
    // An alert filed since the last good turn stays known, so the next failure files none (crash.cut.ts reportUnknownTurn).
    if (r.error) rec.lastError = !r.ok && rec.lastTurnOk === false && rec.lastError?.alerted ? { ...r.error, alerted: true } : r.error;
    else delete rec.lastError;
    rec.lastTurnOk = r.ok;
    if (!r.ok && r.error.class === "context") this.refused(rec);
    this.setStatus(rec, rec.status, true);
  }

  /** The stderr tail of `id`'s running chat child ("" without one), for a turn error nothing else explains. */
  childStderr(id: string): string {
    return this.live.get(id)?.child.stderrTail ?? "";
  }

  /** The uuid of the last user turn written to `id`'s child (this host run), or null. */
  lastTurnUuid(id: string): string | null {
    return this.lastTurns.get(id)?.uuid ?? null;
  }

  /**
   * Failover: writes the last turn again, under a new uuid, to the chat child (started on the same session when there is
   * none). False when there is no turn to resend or the manager runs in a terminal. `uuid`: the new one, so a caller can
   * match the resend's own result before it arrives.
   */
  async resendTurn(id: string, uuid: string = crypto.randomUUID()): Promise<boolean> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const rec = this.get(id);
      const t = this.lastTurns.get(id);
      if (!t || rec.mode === "terminal") return false;
      const live = await this.ensureLive(rec);
      this.sendLive(rec, live, t.text, uuid, t.app, t.images, t.tail);
      return true;
    });
  }

  /**
   * Restarts `id`'s child on the same session so it picks the connection again: now when it is quiet, else at the first
   * status change that finds it quiet (never mid-turn). "none" = no child (its next spawn picks anyway). `note` replaces
   * the chat's "Restarted to use the current Claude connection" (a move to a new Claude Code version says so).
   */
  async restartWhenIdle(id: string, note?: string): Promise<"restarted" | "pending" | "none"> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      if (!this.childRunning(id)) return "none";
      if (!this.quietChild(id)) {
        this.pendingRestart.set(id, note);
        this.log(`manager ${id}: restarts after this turn${note ? ` (${note})` : " on the current Claude connection"}`);
        return "pending";
      }
      this.pendingRestart.delete(id);
      await this.restartLocked(this.get(id), note);
      return "restarted";
    });
  }

  /**
   * Hot swap after the owner changed the list or picked another connection: every running child on another connection
   * than the next spawn's restarts on its session, now when quiet, else after its turn. Never a host restart.
   */
  async applyConnections(): Promise<{ restarted: number; pending: number }> {
    const stale = this.state.managers.filter((m) => this.childRunning(m.id) && this.connStale(m)).map((m) => m.id);
    const done = await Promise.all(stale.map((id) => this.restartWhenIdle(id).catch((err: unknown) => {
      this.log(`manager ${id}: moving to the current Claude connection failed: ${msg(err)}`);
      return "none" as const;
    })));
    this.pumpLine(); // messages held for a connection go out once one is usable again
    return { restarted: done.filter((d) => d === "restarted").length, pending: done.filter((d) => d === "pending").length };
  }

  /**
   * Every status change (turn end, approval answered, child exit) re-checks a manager waiting to restart. Hot swap: a
   * turn that just ended (now `waiting`) on a stale connection restarts on the current one once quiet, never mid-turn.
   */
  protected override setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    const ended = status === "waiting" && rec.status !== "waiting";
    super.setStatus(rec, status, force);
    if (ended && this.childRunning(rec.id) && !this.pendingRestart.has(rec.id) && this.connStale(rec)) {
      this.pendingRestart.set(rec.id, undefined);
      this.log(`manager ${rec.id}: the saved Claude connection changed; restarting on it once quiet`);
    }
    if (this.pendingRestart.has(rec.id) && (!this.childRunning(rec.id) || this.quietChild(rec.id))) this.runPendingRestart(rec.id);
  }

  private childRunning(id: string): boolean {
    return this.live.has(id) || this.terms.has(id);
  }

  private runPendingRestart(id: string): void {
    void this.locks.withWriter(id, async () => {
      if (!this.pendingRestart.has(id)) return;
      if (!this.state.managers.some((m) => m.id === id) || !this.childRunning(id)) return void this.pendingRestart.delete(id);
      if (!this.quietChild(id)) return; // a send that got the lock first keeps it pending
      const note = this.pendingRestart.get(id);
      this.pendingRestart.delete(id);
      await this.restartLocked(this.get(id), note);
    }).catch((err: unknown) => this.log(`manager ${id}: restarting on the current Claude connection failed: ${msg(err)}`));
  }

  /** Under the writer lock with the child quiet: stop it and start it again on the same session. */
  protected async restartLocked(r: ManagerRecord, note?: string): Promise<void> {
    const restarted: UiEvent = { type: "system", kind: "restarted", text: note ?? RESTARTED_TEXT };
    await this.stopLocked(r.id, "restart");
    const release = await this.reserve();
    try {
      const [launch, mod] = [this.hasTranscript(r) ? "resume" : "new", await this.modFor(r.id)] as const;
      if (r.mode === "terminal") this.spawnTerminal(r, launch, mod);
      else this.spawn(r, launch, mod).child.ring.push(restarted); // late subscribers see it until the next turn starts
    } finally {
      release();
    }
    this.d.onEvent({ type: "ev", managerId: r.id, ev: restarted });
    this.log(`manager ${r.id}: ${note ? note.toLowerCase() : `restarted on Claude connection ${r.conn?.name ?? "from the environment"}`}`);
  }

  /** An image turn on a child whose connection can't read images (while another can): restarts it on that entry. */
  protected async restartVision(rec: ManagerRecord): Promise<Live | null> {
    await this.restartLocked(rec);
    return this.live.get(rec.id) ?? null;
  }
}
