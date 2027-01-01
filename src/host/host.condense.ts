import { appendAlert } from "../alerts/alerts.queue.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import type { ImageBlock } from "./chat.attachments.ts";
import { COMPACT_FAILED, type UiEvent } from "./chat.events.ts";
import { resendImages } from "./chat.images.ts";
import { CondenseStore, type KeptChat, type KeptTurn } from "./host.condense.store.ts";
import { ANSWER_ABOVE, back, GO_ON, isRefusal, kept, KEPT_MARK, withoutKeptMark } from "./host.condense.turns.ts";
import type { CondenseDesk, CondenseHooks, Condensing } from "./host.condenser.ts";
import type { ExitReason, HostEvent, ManagerRecord, ManagerStatus } from "./host.types.ts";
import type { LastTurn } from "./manager.connection.ts";
import { hostTurns, ownWords, unreadOf } from "./manager.reattach.ts";
import { TerminalLedger } from "./manager.terminal.ledger.ts";
import type { LiveChild, RegistryDeps } from "./manager.types.ts";
import { hasOpenRequest, topicAsk } from "./topic.ask.ts";
import { TurnLinkTracker } from "./turn.links.ts";
import { partsOf } from "./turn.parts.store.ts";

export { GO_ON, withoutKeptMark };

// A chat's memory is kept in shape by the host (docs/plans/full-chat.md, design points 4 and 6): a big chat is condensed while it is
// quiet, with Claude Code's own `/compact`. That turn is nobody's: it is not his message, it wakes no notification, sound or unread
// mark, and it never runs beside other work. When anything is unsure, nothing is sent. A chat that is refused as too long is condensed at
// once and the message is sent again; else it waits for another connection or a later try. The host never starts a new chat.
// Refused messages wait in a small stored queue (host.condense.store.ts), whole and as they were, and leave it only when a turn with them ended.

/** Claude Code's own command. */
export const CONDENSE = "/compact";
/** Claude Code's own command too, answered without a model call: the chat takes the plugins as installed now. */
const RELOAD = "/reload-plugins";
const MINUTE_MS = 60_000;
/** Quiet this long: he is away. A chat the idle reaper stops earlier is condensed right before that. */
export const QUIET_MS = 20 * MINUTE_MS;
/** A condensing that takes longer, counted from its real start, is interrupted. */
const CONDENSE_MAX_MS = 10 * MINUTE_MS;
/** One whose end did not come by then is given up: the chat counts as normal again. */
const CONDENSE_LOST_MS = 30 * MINUTE_MS;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const WORKING = new Set(["running", "stopping"]);

/** The connection failover, for a refusal that is not about size. `refused`: it switches or waits and then sends what is kept; false when this chat has no connection to move. */
export interface RefusalRoute {
  refused(id: string): boolean;
  holds(id: string): boolean;
  /** The tokens `id`'s connection can hold, when that was learned. */
  window?(id: string): number | null;
}

/** A child that ended so did not end the repair: the host brings the chat back for it. Any other end leaves the message to his next turn. */
export const COMES_BACK: ReadonlySet<ExitReason> = new Set(["reaped", "restart", "connection", "host-restart", "host-stop"]);

/** The registry layer that writes `/compact` and keeps its turn out of everything that listens to chats. */
export abstract class RegistryCondense extends TerminalLedger {
  private hooks: CondenseHooks | null = null;
  private desk: CondenseDesk | null = null;
  private route: RefusalRoute | null = null;
  private readonly store: CondenseStore;
  /** Whoever waits for the open condensing of a chat; after a host restart nobody does, and all the rest is in `mapState.quiet`. */
  private readonly condensing = new Map<string, (ok: boolean) => void>();
  /** The failed turn that is being reported right now. What is in flight before that is in `mapState.flight`, for the next host too. */
  private readonly ended = new Map<string, { uuids: string[]; turns: KeptTurn[]; worked: boolean }>();
  /** New chats whose first turn has not ended: they hold nothing, also when that turn reports no count. */
  private readonly unused = new Set<string>();
  /** The queue is being written: a turn of it does not set it off again. */
  protected flushing = false;
  private readonly links = new TurnLinkTracker();
  private readonly topics = topicAsk({
    openRequest: (id) => !!this.desk && hasOpenRequest(this.desk.db, id),
    alert: (id, text) => void appendAlert(id, { kind: "voice", text }),
    now: () => this.now().getTime(),
  });

  constructor(d: RegistryDeps) {
    super({ ...d, onEvent: (e) => this.hear(e, d.onEvent) });
    this.store = new CondenseStore(this.log);
    this.adoptKept();
  }

  /** The uuid of the last user turn written to `id`'s child: a failover sends that one again by itself. */
  abstract lastTurnUuid(id: string): string | null;

  /** At start: what the last host left in the middle. A turn a taken-over child has not read, or still has in flight, stays; any other that was read is a turn like any other. */
  private adoptKept(): void {
    for (const [, f] of this.bootHandoffs) if (f.mapState?.quiet) hostTurns.add(f.mapState.quiet.uuid);
    for (const [id, f] of this.bootHandoffs) if (f.mapState?.flight?.run) this.links.skip(id);
    this.forgetGone();
    for (const id of this.store.ids()) {
      if (!this.store.get(id)!.turns.some((t) => t.sent)) continue;
      this.store.edit(id, (k) => {
        const inFlight = this.bootHandoffs.get(id)?.mapState?.flight?.sent;
        k.turns = k.turns.filter((t) => !t.read || !!inFlight?.[t.sent!]);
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
    for (const id of this.ended.keys()) if (!here.has(id)) this.ended.delete(id);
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

  useRefusalRoute(route: RefusalRoute): void {
    this.route = route;
  }
  refusalRoute(): RefusalRoute | null {
    return this.route;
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
    return this.live.get(id)?.child.mapState.tokens ?? this.store.get(id)?.tokens;
  }

  /** At a turn's end: the count is stored for the next child. */
  private keepTokens(id: string): void {
    const tokens = this.live.get(id)?.child.mapState.tokens ?? (this.unused.has(id) ? 0 : undefined);
    this.unused.delete(id);
    if (tokens !== undefined && tokens !== this.store.get(id)?.tokens) this.store.edit(id, (k) => void (k.tokens = tokens));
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
      const { promise, resolve } = Promise.withResolvers<boolean>();
      this.ownTurn(rec, live, CONDENSE);
      const day = this.today();
      this.store.edit(id, (k) => Object.assign(k, { day, count: k.day === day ? (k.count ?? 0) + 1 : 1 }));
      const settle = (ok: boolean) => (this.condensing.get(id) === settle && this.condensing.delete(id), resolve(ok));
      this.condensing.set(id, settle);
      void live.child.exited.then(() => settle(false));
      return { ended: promise };
    });
  }

  /** Writes `command` to the child as a turn of the host's own. */
  private ownTurn(rec: ManagerRecord, live: LiveChild, command: typeof CONDENSE | typeof RELOAD): void {
    const { child } = live;
    const uuid = crypto.randomUUID();
    this.recordApp(rec, command); // the prompt hook must never read it as his
    child.mapState.quiet = { uuid, on: true, since: this.now().getTime(), before: { lastEventAt: rec.lastEventAt, ownerStopHeld: rec.ownerStopHeld, hostStopHeld: rec.hostStopHeld }, ...(command === RELOAD ? { reload: true as const } : {}) };
    hostTurns.add(uuid);
    try {
      child.send(command, uuid);
    } catch (err) {
      child.mapState.quiet = undefined;
      hostTurns.delete(uuid);
      throw err;
    }
    void child.exited.then(() => hostTurns.delete(uuid));
    live.turnOpen = true;
    this.refreshStatus(rec, live);
  }

  /** The plugins changed: every chat with a child reloads them, each once it is at rest (the minute tick tries the others again). */
  async reloadPlugins(): Promise<{ sent: number; later: number }> {
    for (const live of this.live.values()) live.child.mapState.reload = true;
    const sent = await Promise.all([...this.live.keys()].map((id) => this.reload(id)));
    const done = sent.filter(Boolean).length;
    return { sent: done, later: sent.length - done };
  }

  /** Sends the reload `id` still owes when it is at rest; whether it did. */
  private async reload(id: string): Promise<boolean> {
    if (this.locks.isLocked(id)) return false;
    return this.locks.withWriter(id, () => {
      const rec = this.state.managers.find((m) => m.id === id);
      const live = this.live.get(id);
      if (!rec || !live?.child.mapState.reload || !this.atRest(rec)) return false;
      this.ownTurn(rec, live, RELOAD);
      delete live.child.mapState.reload;
      return true;
    });
  }

  /** The time limits of open condensings, checked every minute, so they hold after a host restart too. */
  checkCondensing(): void {
    const now = this.now().getTime();
    for (const [id, live] of this.live) {
      const { mapState } = live.child;
      const q = mapState.quiet;
      if (mapState.reload) void this.reload(id).catch((err: unknown) => this.log(`manager ${id}: reloading its plugins failed: ${msg(err)}`));
      if (!q?.on || this.closing) continue;
      if (q.at !== undefined && !q.cut && now - q.at >= CONDENSE_MAX_MS) this.cutCondensing(id, live, q.uuid);
      if (now - (q.at ?? q.since) < CONDENSE_LOST_MS) continue;
      this.log(`manager ${id}: the end of its condensing never came; the chat counts as normal again`);
      mapState.quiet = { ...mapState.quiet!, on: false };
      if (!mapState.flight?.run && !this.behind(live)) live.turnOpen = false;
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
    if (ev.type === "system" && ev.kind === "compact") {
      this.store.edit(id, (k) => void (k.compactAt = Date.now()));
      if (rec?.sizeRefused) (delete rec.sizeRefused, delete rec.ownPick, this.persist()); // smaller now: every connection may take it
    }
    const child = this.live.get(id)?.child;
    this.guard(id, "following what its answers are for", () => this.links.see(id, ev, rec?.sessionId ?? id, child?.mapState.flight?.sent, this.log, child?.ring));
    this.guard(id, "asking for its note's topic", () => this.topics.see(id, ev));
    this.follow(id, ev);
    if (ev.type === "turn_end") this.keepTokens(id); // before the refusal is looked at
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
    const { uuid, before, ok, reload } = this.live.get(id)!.child.mapState.quiet!;
    hostTurns.delete(uuid);
    if (rec && before && ev.cut?.by !== "owner") {
      Object.assign(rec, { ownerStopHeld: before.ownerStopHeld, hostStopHeld: before.hostStopHeld });
      this.persist();
    }
    if (reload) return;
    if (ok) this.keepTokens(id);
    if (!ok) this.tellChat(id, COMPACT_FAILED, out);
    else if (this.store.get(id)?.turns.length) this.store.edit(id, (k) => void (k.condensed = "fresh"));
    const settle = this.condensing.get(id);
    if (settle) settle(!!ok);
    else if (this.keepsRefused(id)) this.hooks?.tooLong(id); // the host that began it is gone
  }

  /** An event of the host's own for the chat page, also for one that opens later. */
  private tellChat(id: string, event: UiEvent, out: (e: HostEvent) => void): void {
    const ev = "at" in event ? event : { ...event, at: this.now().getTime() }; // the page tells a replayed one by it
    this.live.get(id)?.child.ring.push(ev);
    out({ type: "ev", managerId: id, ev });
  }

  /** What the running turn is about and whether it did anything, so a refused one is sent again only when nothing of it happened. */
  private follow(id: string, ev: UiEvent): void {
    const mapState = this.live.get(id)?.child.mapState;
    if (!mapState) return;
    const flight = (mapState.flight ??= {});
    const turn = flight.run ?? { uuids: [], worked: false };
    const read = ev.type === "lifecycle" && ev.state === "started" ? ev.commandUuid : ev.type === "user" ? ev.uuid : null;
    if (read) {
      if (!turn.uuids.includes(read)) turn.uuids.push(read);
      if (this.store.bySent(id, read)) this.store.edit(id, (k) => { for (const t of k.turns) if (t.sent === read) t.read = true; });
    } else if (ev.type === "lifecycle" && ev.state === "cancelled") return this.over(id, [ev.commandUuid], false); // he took it back
    else if (ev.type === "tool_result" || (ev.type === "message" && !isRefusal(ev))) turn.worked = true;
    else if (ev.type !== "turn_end") return;
    if (ev.type !== "turn_end") return void (flight.run = turn);
    delete flight.run;
    const uuids = [...new Set([...turn.uuids, ...(ev.userMessageUuid ? [ev.userMessageUuid] : [])])];
    if (!ev.isError) return this.over(id, uuids, true);
    this.ended.set(id, { uuids, turns: uuids.flatMap((u) => flight.sent?.[u] ?? this.store.bySent(id, u) ?? []), worked: turn.worked });
    for (const u of uuids) delete flight.sent?.[u];
  }

  /** Turns that need no more looking after. `good`: they went through, so with nothing left the next refusal starts from the beginning. */
  private over(id: string, uuids: readonly string[], good: boolean): void {
    const k = this.store.get(id);
    const mine = k?.turns.filter((t) => t.sent && uuids.includes(t.sent)) ?? [];
    const sent = this.live.get(id)?.child.mapState.flight?.sent;
    for (const u of uuids) {
      delete sent?.[u];
      hostTurns.delete(u);
    }
    const anew = good && !!k && mine.length === k.turns.length && !!(k.failed || k.condensed || k.moved || k.away);
    if (!mine.length && !anew) return;
    this.store.edit(id, (x) => {
      x.turns = x.turns.filter((t) => !mine.includes(t));
      if (!anew) return;
      Object.assign(x, { failed: 0, at: 0 });
      for (const f of ["condensed", "moved", "away", "lastTry", "gaveUp"] as const) delete x[f];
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
      for (const t of again) (back(t), (t.refused = true));
      if (!last.worked && last.turns.length) {
        const fresh = last.turns.filter((t) => !k.turns.some((a) => a.of.includes(t.uuid))); // one that waits already is not doubled
        k.turns.push(...fresh.map((t) => ({ ...t, refused: true as const })));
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
    this.ended.delete(rec.id);
    this.links.drop(rec.id);
    this.topics.drop(rec.id);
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

  /** A waiting turn of the app (the hand-over) is in the chat already: written whole again it would stand there twice, so a short line asks for it. */
  shortenRefused(id: string): void {
    this.store.edit(id, (k) => {
      for (const t of k.turns) {
        // A tail shorter than the text is a message behind a note of the app: that one goes again whole.
        if (t.sent || !t.refused || !t.app || t.tail?.his || (t.tail && t.tail.chars < t.text.length) || t.text === GO_ON) continue;
        t.text = ANSWER_ABOVE;
        delete t.tail;
      }
    });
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
    if (rec.lastTurnOk === undefined && rec.transcriptPath === null && !rec.forkedFrom) this.unused.add(rec.id);
    if (!this.flushing && this.keepsRefused(rec.id)) {
      const bare = withoutKeptMark(text);
      const asked = bare !== text || !app || !!tail?.his;
      if (asked) this.store.edit(rec.id, (k) => (Object.assign(k, { failed: 0, at: 0 }), delete k.away, delete k.lastTry, void delete k.gaveUp));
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
    const flight = (live.child.mapState.flight ??= {});
    (flight.sent ??= {})[uuid] = kept(turn); // as the queue keeps it: no pictures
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

