import type { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import { ownCondensing } from "../gateway/gateway.env.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import { carryPath } from "../policy/carry.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { answerUnderway, openWorkOf } from "../tasks/tasks.handover.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import type { ImageBlock } from "./chat.attachments.ts";
import { COMPACT_FAILED, type UiEvent } from "./chat.events.ts";
import { resendImages } from "./chat.images.ts";
import { CondenseStore, type KeptChat, type KeptTurn } from "./host.condense.store.ts";
import type { ExitReason, HostEvent, ManagerRecord, ManagerStatus } from "./host.types.ts";
import type { LastTurn } from "./manager.connection.ts";
import { hostTurns, ownWords, unreadOf } from "./manager.reattach.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { TerminalLedger } from "./manager.terminal.ledger.ts";
import type { LiveChild, RegistryDeps } from "./manager.types.ts";
import { TOO_LONG_RE } from "./turn.error.classify.ts";
import { partsOf } from "./turn.parts.store.ts";

// A chat's memory is kept in shape by the host (docs/plans/full-chat.md, design points 4 and 6): a big chat is condensed while it is
// quiet, with Claude Code's own `/compact`. That turn is nobody's: it is not his message, it wakes no notification, sound or unread
// mark, and it never runs beside other work. When anything is unsure, nothing is sent. A chat that is refused as too long is condensed at
// once and the message is sent again; else the chat goes on in a new one, or the message waits for a later try. Refused messages wait in a
// small stored queue (host.condense.store.ts), whole and as they were, and leave it only when a turn with them ended.

/** Claude Code's own command. */
export const CONDENSE = "/compact";
const MINUTE_MS = 60_000;
/** Quiet this long: he is away. A chat the idle reaper stops earlier is condensed right before that. */
export const QUIET_MS = 20 * MINUTE_MS;
/** Past this the one-hour prompt cache is as good as gone, and reading the whole chat again costs several times more. */
export const CACHE_WARM_MS = 55 * MINUTE_MS;
/** Under this many tokens a chat is left alone. */
export const CONDENSE_MIN_TOKENS = 120_000;
/** A condensing that takes longer, counted from its real start, is interrupted. */
const CONDENSE_MAX_MS = 10 * MINUTE_MS;
/** One whose end did not come by then is given up: the chat counts as normal again. */
const CONDENSE_LOST_MS = 30 * MINUTE_MS;
/** Condensings of one chat in one day, whatever they are for: the last guard against paying for the same thing over and over. */
export const CONDENSE_DAY_MAX = 8;
/** Tries in one quiet spell: the first, and one more after a failed one. */
const TRIES_MAX = 2;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const WORKING = new Set(["running", "stopping"]);

/** Opens the note about what a carry-over left out. One line: the chat page leaves it out by it (`isForManager`, web/lib/chat.system.ts). */
export const LEFT_OUT_HEAD = "[claude-manager] Still open after this chat's memory was tidied (app reminder, not an owner order):";
const LEFT_OUT_MAX = 20;
const LEFT_OUT_CHARS = 200;
/** The carry-over is written by a hook just before Claude Code says it condensed. */
const CARRY_AGE_MS = 2 * MINUTE_MS;

/** The requests (T-n) and questions (Q-n) the carry-over at `path` lists; none when it is missing or from before the condensing at `at`. */
export function carriedRefs(path: string, at: number): Set<string> {
  let text: string;
  try {
    if (statSync(path).mtimeMs < at - CARRY_AGE_MS) return new Set();
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw new Error(`read carry-over ${path}: ${(err as Error).message}`, { cause: err });
  }
  return new Set([...text.matchAll(/^- (T-\d+(?= \[)|Q-\d+)/gm)].map((m) => m[1]!));
}

/** For a turn that was refused after it had begun to work: it is never sent again. One line, left out by the chat page like the note above. */
export const GO_ON = "[claude-manager] This chat's memory was full in the middle of your last turn, so the app tidied it (app reminder, not an owner order). Check what is already done, do not do it twice, and go on; answer the owner's last message if it has no answer yet.";
/** Longest text Claude Code's own "too long" line has: a longer one that says so is the model talking. */
const REFUSAL_CHARS = 300;
/** Rounds of condensing and moving on for one refused message; after that it waits for his next one. */
const REPAIRS_MAX = 3;
const TOO_LONG = "The conversation is too long for the model's context window.";
/** A child that ended so did not end the repair: the host brings the chat back for it. Any other end leaves the message to his next turn. */
const COMES_BACK: ReadonlySet<ExitReason> = new Set(["reaped", "restart", "connection", "host-restart", "host-stop"]);

/** Stands in a record's note for the messages that wait in the queue, so the page can offer them; any turn that takes the note sends them instead of it. */
const KEPT_MARK = "[claude-manager] A message of the owner waits for this chat; it goes with its next turn.";
export function withoutKeptMark(text: string): string {
  const i = text.indexOf(KEPT_MARK);
  if (i < 0) return text;
  const [ahead, after] = [text.slice(0, i), text.slice(i + KEPT_MARK.length)];
  return after ? ahead + after.replace(/^\n\n/, "") : ahead.replace(/\n\n$/, "");
}

/** What only the host's task store and the hand-over know (chat.next.ts gives them at start). `next`: the chat goes on in a new one, everything along. */
export interface CondenseDesk { db: Database; next: (id: string) => Promise<ManagerRecord> }
/** What the registry tells the condenser. */
export interface CondenseHooks {
  /** A turn of the chat ended, other than a condensing. */
  turnEnded(id: string, ok: boolean): void;
  /** Messages the conversation was too long for wait in the queue, and can be looked after now. */
  tooLong(id: string): void;
  /** How many open requests and questions the chat has: all of them come along, in the carry-over or with its next turn. */
  openThings(id: string): number;
  /** What the carry-over after the condensing at `at` (ms) left out, as a note for the chat's next turn; null when it holds everything. */
  leftOut(id: string, at: number): string | null;
}
/** A condensing under way: true once Claude Code condensed the chat, false when it did not. */
export interface Condensing { ended: Promise<boolean> }

/** Claude Code's own line about the refusal, not an answer. */
const isRefusal = (ev: Extract<UiEvent, { type: "message" }>): boolean =>
  !ev.toolUses.length && (ev.error !== undefined || (ev.text.length <= REFUSAL_CHARS && TOO_LONG_RE.test(ev.text)));

/** `turn` as the queue keeps it. */
const kept = (t: LastTurn): KeptTurn => {
  const earlier = t.images?.filter((b) => b.tag?.earlier).length;
  return { uuid: t.uuid, of: [t.uuid], text: t.text, app: t.app, ...(t.tail ? { tail: t.tail } : {}), ...(earlier ? { earlier } : {}) };
};
/** It waits in the queue again. */
const back = (t: KeptTurn): void => {
  t.of.push(t.sent!);
  delete t.sent;
  delete t.read;
};

/** The registry layer that writes `/compact` and keeps its turn out of everything that listens to chats. */
export abstract class RegistryCondense extends TerminalLedger {
  private hooks: CondenseHooks | null = null;
  private desk: CondenseDesk | null = null;
  private readonly store: CondenseStore;
  /** Whoever waits for the open condensing of a chat; after a host restart nobody does, and all the rest is in `mapState.quiet`. */
  private readonly condensing = new Map<string, (ok: boolean) => void>();
  /** Turns written to the live child that have not ended, by uuid. */
  private readonly written = new Map<string, Map<string, LastTurn>>();
  /** The running turn: the messages in it, and whether it answered or did anything yet. */
  private readonly running = new Map<string, { uuids: Set<string>; worked: boolean }>();
  /** The failed turn that is being reported right now. */
  private readonly ended = new Map<string, { uuids: string[]; turns: LastTurn[]; worked: boolean }>();
  /** The queue is being written: a turn of it does not set it off again. */
  private flushing = false;

  constructor(d: RegistryDeps) {
    super({ ...d, onEvent: (e) => this.hear(e, d.onEvent) });
    this.store = new CondenseStore(this.log);
    this.adoptKept();
  }

  /** The uuid of the last user turn written to `id`'s child: a failover sends that one again by itself. */
  abstract lastTurnUuid(id: string): string | null;

  /** At start: what the last host left in the middle. A turn a taken-over child has not read is still on its way; one that was read is a turn like any other. */
  private adoptKept(): void {
    for (const [, f] of this.bootHandoffs) if (f.mapState?.quiet) hostTurns.add(f.mapState.quiet.uuid);
    this.forgetGone();
    for (const id of this.store.ids()) {
      if (!this.store.get(id)!.turns.some((t) => t.sent)) continue;
      this.store.edit(id, (k) => {
        k.turns = k.turns.filter((t) => !t.read);
        for (const t of k.turns) if (t.sent) this.bootHandoffs.has(id) ? hostTurns.add(t.sent) : back(t);
      });
    }
  }

  /** What is remembered of chats that are gone goes too. */
  forgetGone(): void {
    const here = new Set(this.state.managers.map((m) => m.id));
    for (const id of this.store.ids()) if (!here.has(id)) {
      for (const t of this.store.get(id)!.turns) if (t.sent) hostTurns.delete(t.sent);
      this.store.drop(id);
    }
    for (const map of [this.written, this.running, this.ended]) for (const id of map.keys()) if (!here.has(id)) map.delete(id);
  }

  useCondenser(hooks: CondenseHooks): void {
    this.hooks = hooks;
  }
  useDesk(desk: CondenseDesk): void {
    this.desk = desk;
  }
  condenseDesk(): CondenseDesk | null {
    return this.desk;
  }

  /** How long `id` is quiet, when that is long enough, and how much it holds; null when it has no child, is busy, or its size is unknown. */
  condenseView(id: string): { quietMs: number; dueMs: number; tokens: number } | null {
    const rec = this.state.managers.find((m) => m.id === id);
    const live = this.live.get(id);
    const tokens = live?.child.mapState.tokens;
    if (!rec || !live || !tokens || !this.atRest(rec)) return null;
    const reapedAt = (rec.workspace ? this.d.settings.workspaceIdleStopMin : this.d.settings.hostIdleSuspendMin) * MINUTE_MS;
    return { quietMs: this.now().getTime() - live.activeAt, dueMs: Math.min(QUIET_MS, reapedAt), tokens };
  }

  /** Tokens `id` holds, as its last turn said; undefined while unknown. */
  condenseTokens(id: string): number | undefined {
    return this.live.get(id)?.child.mapState.tokens;
  }

  private today(): string {
    return this.now().toISOString().slice(0, 10);
  }
  /** How often `id` was condensed by the host today. */
  condensedToday(id: string): number {
    const k = this.store.get(id);
    return k?.day === this.today() ? k.count ?? 0 : 0;
  }

  /** Nothing at all runs or waits in the chat: no turn, helper, approval, shell, message turn or condensing. */
  private atRest(rec: ManagerRecord): boolean {
    const live = this.live.get(rec.id);
    return !!live && this.noTurn(rec, live) && this.isQuiet(rec.id, live)
      && !live.workers.list().some((w) => WORKING.has(w.status)) && live.workers.shells.list(this.now().getTime(), Infinity).length === 0;
  }

  /** No turn of any kind is open or waits in Claude Code, and nothing waits for an approval. */
  private noTurn(rec: ManagerRecord, live: LiveChild): boolean {
    const { quiet, turn } = live.child.mapState;
    return !this.closing && rec.mode === "chat" && !rec.resumeAt && !live.turnOpen && !live.message && !quiet?.on && !(quiet && turn === quiet.uuid) && !live.agents.size
      && !this.behind(live) && !live.child.openToolCalls().length && !this.pendingFor(rec.id).length;
  }

  /** A turn that is not the host's own was written to the child, which has not read it yet. */
  private behind(live: LiveChild): boolean {
    const own = live.child.mapState.quiet?.uuid;
    return live.child.unreadTurns().some((t) => t.uuid !== own);
  }

  /**
   * Condenses `id` now, in a turn of its own. Null when it is not at rest, `ready` says no, or anybody waits to write to it: a message on
   * its way goes first. One that comes later waits behind it in Claude Code, as behind any turn. `repair`: the chat can't take a turn any
   * more, so helpers and shells may run on beside it (they keep running, as when Claude Code condenses by itself).
   */
  async condense(id: string, ready: () => boolean, repair = false): Promise<Condensing | null> {
    if (this.locks.isLocked(id)) return null;
    return this.locks.withWriter(id, () => {
      const rec = this.state.managers.find((m) => m.id === id);
      const live = this.live.get(id);
      if (!rec || !live || !(repair ? this.noTurn(rec, live) : this.atRest(rec)) || !ready()) return null;
      const { child } = live;
      const uuid = crypto.randomUUID();
      const { promise, resolve } = Promise.withResolvers<boolean>();
      this.recordApp(rec, CONDENSE); // the prompt hook must never read it as his
      child.mapState.quiet = { uuid, on: true, since: this.now().getTime(), before: { lastEventAt: rec.lastEventAt, ownerStopHeld: rec.ownerStopHeld, hostStopHeld: rec.hostStopHeld } };
      hostTurns.add(uuid);
      try {
        child.send(CONDENSE, uuid);
      } catch (err) {
        child.mapState.quiet = undefined;
        hostTurns.delete(uuid);
        throw err;
      }
      const day = this.today();
      this.store.edit(id, (k) => Object.assign(k, { day, count: k.day === day ? (k.count ?? 0) + 1 : 1 }));
      const settle = (ok: boolean) => (this.condensing.get(id) === settle && this.condensing.delete(id), resolve(ok));
      this.condensing.set(id, settle);
      void child.exited.then(() => (hostTurns.delete(uuid), settle(false)));
      live.turnOpen = true;
      this.refreshStatus(rec, live);
      return { ended: promise };
    });
  }

  /** The time limits of open condensings, checked every minute, so they hold after a host restart too. */
  checkCondensing(): void {
    const now = this.now().getTime();
    for (const [id, live] of this.live) {
      const { mapState } = live.child;
      const q = mapState.quiet;
      if (!q?.on || this.closing) continue;
      if (q.at !== undefined && !q.cut && now - q.at >= CONDENSE_MAX_MS) this.cutCondensing(id, live, q.uuid);
      if (now - (q.at ?? q.since) < CONDENSE_LOST_MS) continue;
      this.log(`manager ${id}: the end of its condensing never came; the chat counts as normal again`);
      mapState.quiet = { ...mapState.quiet!, on: false };
      if (!this.running.has(id) && !this.behind(live)) live.turnOpen = false;
      this.condensing.get(id)?.(false);
      const rec = this.state.managers.find((m) => m.id === id);
      if (rec) this.refreshStatus(rec, live);
    }
  }

  /**
   * Interrupts the condensing `uuid`. Under the lock, so nothing is written to the child until it is over, and never with a message waiting
   * behind: the condensing could end on its own just then, and the interrupt would hit that message.
   */
  private cutCondensing(id: string, live: LiveChild, uuid: string): void {
    void this.locks.withWriter(id, async () => {
      const { mapState } = live.child;
      if (this.live.get(id) !== live || mapState.turn !== uuid || !mapState.quiet || this.behind(live)) return;
      mapState.quiet.cut = true;
      this.log(`manager ${id}: condensing stopped after ${CONDENSE_MAX_MS / MINUTE_MS} min`);
      await live.child.interrupt();
    }).catch((err: unknown) => this.log(`manager ${id}: interrupting its condensing failed: ${msg(err)}`));
  }

  /** Every event of a child passes here on its way out: those of the host's own turn end here. */
  private hear(e: HostEvent, out: (e: HostEvent) => void): void {
    if (e.type !== "ev") return out(e);
    const id = e.managerId;
    const ev = e.ev as UiEvent;
    const quiet = this.live.get(id)?.child.mapState.quiet;
    const ours = (ev.type === "turn_end" && !!ev.quiet) || (ev.type === "lifecycle" && !!quiet && ev.commandUuid === quiet.uuid);
    const rec = this.state.managers.find((m) => m.id === id); // unset for a chat forgotten meanwhile
    if (rec && quiet?.before && (ours || quiet.on)) rec.lastEventAt = quiet.before.lastEventAt;
    if (ours && quiet) {
      if (ev.type === "lifecycle" && ev.state === "started") quiet.at ??= this.now().getTime();
      if (ev.type === "turn_end") this.condenseEnded(id, rec, ev, out);
      return;
    }
    if (ev.type === "system" && ev.kind === "compact") this.store.edit(id, (k) => void (k.compactAt = Date.now()));
    this.follow(id, ev);
    out(e);
    if (ev.type === "turn_end") {
      if (ev.isError) this.failedOtherwise(id, ev);
      this.hooks?.turnEnded(id, !ev.isError);
    }
    if (ev.type !== "system" || ev.kind !== "compact" || ev.summary) return;
    let carried = 0;
    this.guard(id, "counting what it carried over", () => { carried = this.hooks?.openThings(id) ?? 0; });
    if (carried) this.tellChat(id, { ...ev, carried }, out);
  }

  /** The host's own turn is over: the record says what it said before, and whoever waited for it goes on. */
  private condenseEnded(id: string, rec: ManagerRecord | undefined, ev: Extract<UiEvent, { type: "turn_end" }>, out: (e: HostEvent) => void): void {
    const { uuid, before, ok } = this.live.get(id)!.child.mapState.quiet!;
    hostTurns.delete(uuid);
    if (rec && before && ev.cut?.by !== "owner") {
      Object.assign(rec, { ownerStopHeld: before.ownerStopHeld, hostStopHeld: before.hostStopHeld });
      this.persist();
    }
    if (!ok) this.tellChat(id, COMPACT_FAILED, out);
    else if (this.store.get(id)?.turns.length) this.store.edit(id, (k) => void (k.condensed = "fresh"));
    const settle = this.condensing.get(id);
    if (settle) settle(!!ok);
    else if (this.keepsRefused(id)) this.hooks?.tooLong(id); // the host that began it is gone
  }

  /** An event of the host's own for the chat page, also for one that opens later. */
  private tellChat(id: string, ev: UiEvent, out: (e: HostEvent) => void): void {
    this.live.get(id)?.child.ring.push(ev);
    out({ type: "ev", managerId: id, ev });
  }

  /** What the running turn is about and whether it did anything, so a refused one is sent again only when nothing of it happened. */
  private follow(id: string, ev: UiEvent): void {
    const turn = this.running.get(id) ?? { uuids: new Set<string>(), worked: false };
    const read = ev.type === "lifecycle" && ev.state === "started" ? ev.commandUuid : ev.type === "user" ? ev.uuid : null;
    if (read) {
      turn.uuids.add(read);
      if (this.store.bySent(id, read)) this.store.edit(id, (k) => { for (const t of k.turns) if (t.sent === read) t.read = true; });
    } else if (ev.type === "lifecycle" && ev.state === "cancelled") return this.over(id, [ev.commandUuid], false); // he took it back
    else if (ev.type === "tool_result" || (ev.type === "message" && !isRefusal(ev))) turn.worked = true;
    else if (ev.type !== "turn_end") return;
    if (ev.type !== "turn_end") return void this.running.set(id, turn);
    this.running.delete(id);
    if (ev.userMessageUuid) turn.uuids.add(ev.userMessageUuid);
    const uuids = [...turn.uuids];
    if (!ev.isError) return this.over(id, uuids, true);
    const written = this.written.get(id);
    this.ended.set(id, { uuids, turns: uuids.flatMap((u) => written?.get(u) ?? this.store.bySent(id, u) ?? []), worked: turn.worked });
    for (const u of uuids) written?.delete(u);
  }

  /** Turns that need no more looking after. `good`: they went through, so with nothing left the next refusal starts from the beginning. */
  private over(id: string, uuids: readonly string[], good: boolean): void {
    const k = this.store.get(id);
    const mine = k?.turns.filter((t) => t.sent && uuids.includes(t.sent)) ?? [];
    for (const u of uuids) {
      this.written.get(id)?.delete(u);
      hostTurns.delete(u);
    }
    const anew = good && !!k && mine.length === k.turns.length && !!(k.failed || k.condensed || k.moved);
    if (!mine.length && !anew) return;
    this.store.edit(id, (x) => {
      x.turns = x.turns.filter((t) => !mine.includes(t));
      if (!anew) return;
      Object.assign(x, { failed: 0, at: 0 });
      for (const f of ["condensed", "moved", "gaveUp"] as const) delete x[f];
    });
  }

  /**
   * A turn failed for another reason than its length. A message of the queue in it is looked after like any other: the failover sends the
   * last turn again, he hears of the rest. But one that is not the last, and that nothing worked on, would be lost: it waits here again.
   */
  private failedOtherwise(id: string, ev: Extract<UiEvent, { type: "turn_end" }>): void {
    const last = this.ended.get(id);
    this.ended.delete(id);
    if (!last) return;
    const cut = !!ev.cut || ev.subtype === "interrupted" || ev.terminalReason === "interrupted" || ev.terminalReason === "aborted";
    const lost = last.worked || cut ? [] : last.uuids.filter((u) => u !== this.lastTurnUuid(id) && this.store.bySent(id, u));
    if (lost.length) this.store.edit(id, (k) => {
      for (const t of k.turns) if (t.sent && lost.includes(t.sent)) back(t);
      Object.assign(k, { failed: k.failed + 1, at: this.now().getTime() + QUIET_MS });
    });
    this.over(id, last.uuids, false);
  }

  /**
   * The turn that just ended was refused: the conversation is too long. What it was about waits in the queue: his messages when nothing of
   * them was worked on, else GO_ON.
   */
  protected refused(rec: ManagerRecord): void {
    const last = this.ended.get(rec.id);
    this.ended.delete(rec.id);
    if (!last || !this.hooks || rec.mode !== "chat" || !this.live.has(rec.id)) return;
    this.store.edit(rec.id, (k) => {
      if (k.condensed) k.condensed = "spent";
      const again = k.turns.filter((t) => t.sent && last.uuids.includes(t.sent));
      again.forEach(back);
      if (!last.worked && last.turns.length) {
        k.turns.push(...last.turns.filter((t) => !again.some((a) => a.of.includes(t.uuid))).map(kept));
        return;
      }
      const goOn = k.turns.find((t) => t.text === GO_ON && !t.sent) ?? { uuid: crypto.randomUUID(), of: [], text: GO_ON, app: true };
      goOn.of = [...new Set([...goOn.of, ...again.flatMap((t) => t.of), ...last.uuids])];
      k.turns = [...k.turns.filter((t) => t !== goOn && !again.includes(t)), goOn];
    });
    for (const u of last.uuids) hostTurns.delete(u);
    this.hooks.tooLong(rec.id);
  }

  /** The child ended: what it had not read waits in the queue again. Unless the chat comes back by itself, the page says it was not sent. */
  private childGone(rec: ManagerRecord): void {
    for (const m of [this.written, this.running, this.ended]) m.delete(rec.id);
    const k = this.store.get(rec.id);
    if (!k?.turns.length || this.closing) return; // a host that stops leaves the queue to the next one
    for (const t of k.turns) if (t.sent) hostTurns.delete(t.sent);
    if (k.turns.some((t) => t.sent)) this.store.edit(rec.id, (x) => {
      x.turns = x.turns.filter((t) => !t.read);
      for (const t of x.turns) if (t.sent) back(t);
    });
    if (rec.exit && !COMES_BACK.has(rec.exit.reason)) this.markUnsent(rec);
  }

  /** The waiting messages stand in the record's note: the page says they were not sent, and any turn that takes the note sends them. */
  private markUnsent(rec: ManagerRecord): void {
    const fresh = this.store.waiting(rec.id).filter((t) => !rec.unread?.uuids.includes(t.uuid));
    if (!fresh.length) return;
    rec.unread = unreadOf(fresh.flatMap((t) => [t.uuid, ...t.of]), fresh.flatMap((t) => ownWords(t.text, partsOf(t.text, t.text, "", t.tail) ?? undefined) ?? []), rec.unread);
    if (rec.note?.includes(KEPT_MARK)) return;
    if (!rec.note) rec.ownerNote = KEPT_MARK; // alone it does not make his next message the app's
    rec.note = rec.note ? `${rec.note}\n\n${KEPT_MARK}` : KEPT_MARK;
  }

  /** A refused message waits for `id`. */
  keepsRefused(id: string): boolean {
    return this.store.waiting(id).length > 0;
  }
  /** How far the repair of `id` is; undefined when nothing waits. */
  repairOf(id: string): Readonly<KeptChat> | undefined {
    return this.keepsRefused(id) ? this.store.get(id) : undefined;
  }
  noteRepair(id: string, change: Partial<KeptChat>): void {
    this.store.edit(id, (k) => Object.assign(k, change));
  }

  /** The host gave up on the refused message: from now on the page says it was not sent. */
  showRefused(id: string): void {
    const rec = this.get(id);
    this.markUnsent(rec);
    this.setStatus(rec, rec.status, true);
  }

  /** Sends the refused messages again as they were, each once; how many. None when another turn took them along. */
  resendRefused(id: string): Promise<number> {
    return this.locks.withWriter(id, () => {
      const [rec, live] = [this.get(id), this.live.get(id)];
      return live ? this.flush(rec, live) : 0;
    });
  }

  /** The refused messages of `from` go on in `to`: whole, with their pictures. They wait there when it can't take them now. */
  async moveRefused(from: string, to: string): Promise<void> {
    if (!this.keepsRefused(from)) return;
    this.store.move(from, to);
    await this.resendRefused(to);
  }

  /** Writes the waiting messages, oldest first; the last one under `lastUuid` when given. One that can't be written stays, with those after it. */
  private flush(rec: ManagerRecord, live: LiveChild, lastUuid?: string): number {
    const turns = this.store.waiting(rec.id);
    this.flushing = true;
    try {
      turns.forEach((t, i) => {
        const uuid = (i === turns.length - 1 && lastUuid) || crypto.randomUUID();
        let images: ImageBlock[] | undefined;
        this.guard(rec.id, "reading the images of a refused message", () => {
          images = resendImages([t.uuid], { uuid, managerId: rec.id, sessionId: rec.sessionId ?? rec.id, again: { earlier: t.earlier ?? 0 } }, this.log);
        });
        (live.child.mapState.again ??= {})[uuid] = [...t.of];
        this.sendLive(rec, live, t.text, uuid, t.app, images, t.tail);
        hostTurns.add(uuid);
        this.store.edit(rec.id, () => void (t.sent = uuid));
      });
    } finally {
      this.flushing = false;
    }
    return turns.length;
  }

  /**
   * Waiting messages go ahead of a turn of his, of one that takes the note about them, and of any that waits behind a condensing. The first
   * turn after a condensing takes along what the carry-over left out. It is the app's note, so the chat page draws the message after it alone.
   */
  protected override sendLive(rec: ManagerRecord, live: LiveChild, text: string, uuid: string, app: boolean, images?: ImageBlock[], tail?: TurnTail): void {
    const quiet = !!live.child.mapState.quiet?.on;
    if (!this.flushing && this.keepsRefused(rec.id)) {
      const bare = withoutKeptMark(text);
      const asked = bare !== text || !app || !!tail?.his;
      if (asked) this.store.edit(rec.id, (k) => (Object.assign(k, { failed: 0, at: 0 }), void delete k.gaveUp));
      if (asked || quiet) this.flush(rec, live, bare ? undefined : uuid);
      if (!bare) return;
      text = bare;
      tail &&= { ...tail, chars: Math.min(tail.chars, bare.length) };
    }
    const note = this.leftOut(rec.id);
    if (note) super.sendLive(rec, live, `${note}\n\n${text}`, uuid, true, images, tail ?? { chars: text.length });
    else super.sendLive(rec, live, text, uuid, app, images, tail);
    if (note !== undefined && this.store.get(rec.id)?.compactAt) this.store.edit(rec.id, (k) => void delete k.compactAt);
    const turn: LastTurn = { uuid, text, app, ...(images ? { images } : {}), ...(tail ? { tail } : {}) };
    this.written.set(rec.id, (this.written.get(rec.id) ?? new Map<string, LastTurn>()).set(uuid, turn));
    if (!quiet || this.flushing) return;
    // Whatever becomes of the condensing, what waits behind it is not lost or cut.
    hostTurns.add(uuid);
    this.store.edit(rec.id, (k) => void k.turns.push({ ...kept(turn), sent: uuid }));
  }

  /** Undefined when it could not be checked: the turn after this one tries again. */
  private leftOut(id: string): string | null | undefined {
    const at = this.store.get(id)?.compactAt;
    if (at === undefined || !this.hooks) return null;
    try {
      return this.hooks.leftOut(id, at);
    } catch (err) {
      this.log(`manager ${id}: checking its carry-over failed: ${msg(err)}`);
      return undefined;
    }
  }

  /** A condensing is no work of the chat: it stays "waiting", unless a message came in behind it. */
  protected override setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    const live = this.live.get(rec.id);
    if (!live) this.childGone(rec);
    super.setStatus(rec, status === "working" && live?.child.mapState.quiet?.on && !this.behind(live) ? "waiting" : status, force);
  }
}

export interface CondenserDeps {
  reg: ManagerRegistry;
  now?: () => number;
  /** The spending limit holds this chat. */
  paused: (id: string) => boolean;
  log: (line: string) => void;
  env?: Record<string, string | undefined>;
}

/** Decides when a chat is condensed; `tick` runs with the idle reaper, right before it. */
export class Condenser implements CondenseHooks {
  /** Tries in the running quiet spell of each chat. */
  private readonly tries = new Map<string, number>();
  /** Chats whose refused message is being looked after right now. */
  private readonly repairing = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly d: CondenserDeps) {
    this.now = d.now ?? Date.now;
    d.reg.useCondenser(this);
  }

  turnEnded(id: string, _ok: boolean): void {
    this.tries.delete(id);
    this.look(id); // a message may have waited for just this turn to end
  }

  tooLong(id: string): void {
    void this.repair(id);
  }

  /** Looks after the refused message of `id`, if one waits and its time has come. */
  private look(id: string): void {
    const k = this.d.reg.repairOf(id);
    if (k && !k.gaveUp && this.now() >= k.at) void this.repair(id);
  }

  /** One round for the refused message of `id`; what does not work out is tried again later, and after REPAIRS_MAX rounds he is told it was not sent. */
  private async repair(id: string): Promise<void> {
    if (this.repairing.has(id)) return;
    this.repairing.add(id);
    const { reg, log } = this.d;
    try {
      if ((reg.repairOf(id)?.failed ?? 0) >= REPAIRS_MAX) return this.giveUp(id);
      const done = await this.round(id).catch((err: unknown) => (log(`manager ${id}: looking after its refused message failed: ${msg(err)}`), "failed" as const));
      if (done === "stopped") return this.giveUp(id);
      if (done !== "failed") return;
      const failed = (reg.repairOf(id)?.failed ?? 0) + 1;
      reg.noteRepair(id, { failed, at: this.now() + QUIET_MS, condensed: undefined });
      if (failed >= REPAIRS_MAX) return this.giveUp(id);
      this.tell(id, `${TOO_LONG} Your message is kept; the app tries again by itself in a quiet moment`, "ignore");
    } finally {
      this.repairing.delete(id);
    }
  }

  /** Gone, or he pressed Stop, or it ended in a way that leaves the next step to him: nothing goes on by itself then. */
  private stopped(id: string): boolean {
    const m = this.d.reg.list().find((x) => x.id === id);
    return !m || !!m.ownerStopHeld || (m.pid === null && !!m.exit && !COMES_BACK.has(m.exit.reason));
  }

  /** Condense and send it again; when that was done already or does not work, go on in a new chat. "busy": nothing could be begun now. */
  private async round(id: string): Promise<"done" | "busy" | "failed" | "stopped"> {
    const { reg, log, paused } = this.d;
    if (!reg.keepsRefused(id)) return "done"; // another turn took it along
    const rec = reg.list().find((m) => m.id === id);
    if (rec?.resumeAt) return "busy"; // the crash resume brings it back
    if (this.stopped(id)) return "stopped";
    if (paused(id)) return "busy";
    if (rec!.pid === null) await reg.resume(id); // put to sleep meanwhile
    if (!reg.repairOf(id)?.condensed && reg.condensedToday(id) < CONDENSE_DAY_MAX) {
      const run = await reg.condense(id, () => !paused(id), true);
      if (!run) return "busy";
      log(`manager ${id}: the conversation was refused as too long; condensing its memory`);
      const ok = await run.ended;
      if (!ok && this.stopped(id)) return "stopped";
      if (!ok) log(`manager ${id}: condensing failed; going on in a new chat`);
      else if (!reg.keepsRefused(id)) return log(`manager ${id}: memory condensed; the refused message went along with another turn`), "done";
    }
    if (reg.repairOf(id)?.condensed === "fresh") {
      const n = await reg.resendRefused(id);
      log(`manager ${id}: memory condensed; ${n} refused message(s) sent again`);
      return "done";
    }
    const desk = reg.condenseDesk();
    if (reg.repairOf(id)?.moved) return log(`manager ${id}: still too long in the new chat; not moved again`), "failed";
    if (!desk || paused(id) || reg.list().find((m) => m.id === id)?.continuedIn) return "failed";
    const fresh = await desk.next(id); // takes the messages along, or puts everything back and throws
    log(`manager ${id}: too long to go on; it goes on in ${fresh.id}`);
    return "done";
  }

  private giveUp(id: string): void {
    const { reg, log } = this.d;
    if (!reg.keepsRefused(id) || !reg.list().some((m) => m.id === id)) return;
    log(`manager ${id}: its refused message is kept and goes with the next one`);
    reg.noteRepair(id, { gaveUp: true });
    reg.showRefused(id);
    this.tell(id, `${TOO_LONG} Your message is kept and goes with your next one`, "owner");
  }

  private tell(id: string, message: string, next: "ignore" | "owner"): void {
    this.d.reg.noteTurn(id, { ok: false, error: { class: "context", message, at: new Date(this.now()).toISOString(), next, retry: null } });
  }

  private openWork(id: string): { ref: string; text: string }[] {
    const desk = this.d.reg.condenseDesk();
    if (!desk) return [];
    const { requests, questions } = openWorkOf(desk.db, id);
    return [...requests.map((r) => ({ ref: taskRef(r.id), text: r.title })), ...questions.map((q) => ({ ref: `Q-${q.id}`, text: q.text }))];
  }

  openThings(id: string): number {
    return this.openWork(id).length;
  }

  leftOut(id: string, at: number): string | null {
    const { reg, log } = this.d;
    const m = reg.list().find((x) => x.id === id);
    const open = this.openWork(id);
    if (!m || !open.length) return null;
    const carried = carriedRefs(carryPath(m.projectKey, m.sessionId ?? id), at);
    const missing = open.filter((o) => !carried.has(o.ref));
    if (!missing.length) return null;
    log(`manager ${id}: the carry-over left out ${missing.length} of ${open.length} open things; they go with this turn`);
    const line = (o: { ref: string; text: string }) => `${o.ref} ${redactSecrets(o.text).replace(/\s+/g, " ").trim().slice(0, LEFT_OUT_CHARS)}`;
    const more = missing.slice(LEFT_OUT_MAX).map((o) => o.ref);
    return `${LEFT_OUT_HEAD} ${missing.slice(0, LEFT_OUT_MAX).map(line).join("; ")}${more.length ? `; also ${more.join(", ")}` : ""}`;
  }

  /** One pass over the chats; resolves once every condensing that is due has begun. */
  async tick(): Promise<void> {
    const { reg, log } = this.d;
    const chats = reg.list();
    reg.forgetGone();
    for (const id of this.tries.keys()) if (!chats.some((m) => m.id === id)) this.tries.delete(id);
    reg.checkCondensing();
    for (const m of chats) this.look(m.id);
    await Promise.all(chats.map((m) => this.quiet(m).catch((err: unknown) => log(`manager ${m.id}: condensing not started: ${msg(err)}`))));
  }

  private async quiet(m: ManagerRecord): Promise<void> {
    const { reg, log } = this.d;
    const tries = this.tries.get(m.id) ?? 0;
    // After a failed turn the next one would likely fail too.
    if (tries >= TRIES_MAX || m.lastTurnOk === false || reg.condensedToday(m.id) >= CONDENSE_DAY_MAX || !this.due(m.id) || !this.mayCondense(m)) return;
    const run = await reg.condense(m.id, () => this.due(m.id) && this.mayCondense(m));
    if (!run) return;
    this.tries.set(m.id, tries + 1);
    log(`manager ${m.id}: quiet and big (${reg.condenseTokens(m.id)} tokens); condensing its memory`);
    void run.ended.then((ok) => {
      if (ok) this.tries.set(m.id, TRIES_MAX); // never twice in one quiet spell
      log(`manager ${m.id}: ${ok ? `memory condensed (${reg.condenseTokens(m.id) ?? "?"} tokens left)` : `condensing failed${tries + 1 < TRIES_MAX ? "; one more try later" : "; not tried again before its next turn"}`}`);
    });
  }

  private due(id: string): boolean {
    const v = this.d.reg.condenseView(id);
    return !!v && v.quietMs >= v.dueMs && v.quietMs < CACHE_WARM_MS && v.tokens > CONDENSE_MIN_TOKENS;
  }

  /** The spending limit allows it, no answer of his is on its way, and he did not turn condensing off. Unknown counts as no. */
  private mayCondense(m: ManagerRecord): boolean {
    const desk = this.d.reg.condenseDesk();
    return !!desk && !this.d.paused(m.id) && !answerUnderway(desk.db, m.id) && !ownCondensing(this.d.env ?? process.env, m.cwd).off;
  }
}
