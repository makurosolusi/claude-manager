import type { PickOptions } from "../claude/connections.pick.ts";
import type { ConnEntry, ConnFailure, ConnPick, ConnRef, ConnSwitchCause } from "../claude/connections.types.ts";
import type { UiEvent } from "./chat.events.ts";
import { ModelBlocks } from "./connection.blocks.ts";
import { GoOn } from "./connection.goon.ts";
import { failureOf, NETWORK_CLASSES, RateLimits, SERVER_FAILS_BEFORE_MARK, type LimitNote, type SeenFailure } from "./connection.failure.ts";
import { balanceWait, plainMove } from "./connection.plain.ts";
import { fromRef,SwitchNotices, VERB } from "./connection.notices.ts";
import { ChatParking, ResumeQueue, type ParkJob } from "./connection.park.ts";
import { ProbeGate, type ProbeVerdict } from "./connection.probe.ts";
import { resumeJob } from "./connection.resume.ts";
import type { ResumeTimers } from "./crash.resume.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import { TURN_RETRY_DELAY_MS, TurnResults } from "./connection.turns.ts";
import type { FailoverDeps, TurnErrorClass } from "./connection.types.ts";
import type { WorkerView } from "./workers.types.ts";

// Session failover (design "Session failover"): a chat child whose connection fails for real (401/403/billing, 429) is
// stopped as "connection", its entry marked, and it resumes on the same session with the next usable entry: with a
// note when its last turn was accepted (the user replay was seen), else with that turn sent once more. Resumes run
// FIFO, at most FAILOVER_CONCURRENCY at a time, each after a 0-FAILOVER_JITTER_MS pause, so ten chats failing together
// don't hit the next connection at once. Terminal children never switch by themselves (health offers a restart).

export { FAILOVER_CONCURRENCY, FAILOVER_JITTER_MS } from "./connection.park.ts";
export { failoverNote } from "./connection.resume.ts";

type Job = ParkJob;
/** Messages the host keeps because a chat was refused with them (host.condense.ts): a resume sends these, not the last turn or a note. */
export interface KeptMessages { keeps(id: string): boolean; send(id: string): Promise<number> }
/** What one chat alone stays off (manager.connection.ts): an entry that refused its size; and the pick it has of its own. */
export interface ChatRefusals {
  noteSizeRefusal(id: string, entry: ConnEntry): void;
  detoured(id: string): boolean;
  pickFor(id: string, o?: PickOptions): ConnPick | undefined;
  notePick(id: string, entry: ConnEntry | null): void;
}
/** One failure the chat moves away from: who, its class, the note's word and the history line's cause. `keepPick`: the current pick stays. */
interface Failed { from: ConnRef; cls: TurnErrorClass; why: ParkJob["why"]; cause: ConnSwitchCause; detail?: string; limit?: LimitNote; refused?: true; keepPick?: true }

const REAL_TIMERS: ResumeTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** In the error of a chat stopped for a refusal: the next host knows that job by it. */
const REFUSED_IT = "refused the request; the app";

export class ConnectionFailover {
  /** What a 429 is judged by (connection.failure.ts). */
  private readonly limits = new RateLimits();
  /** The last turn uuid whose user replay each manager's child printed. */
  private readonly accepted = new Map<string, string>();
  /** The uuid our own resend wrote, per manager: that turn is never resent again. */
  private readonly resent = new Map<string, string>();
  /** Switches since the manager's last good turn (capped at the entry count). */
  private readonly switches = new Map<string, number>();
  /** Transient 5xx spells per entry id since its last good turn (marks at SERVER_FAILS_BEFORE_MARK). */
  private readonly serverFails = new Map<string, number>();
  /** Chats with no access to their model on an entry whose check goes through: never resumed there (connection.blocks.ts). */
  private readonly blocks: ModelBlocks;
  /** Managers stopped for a switch and not resumed yet. */
  private readonly handling = new Set<string>();
  /** Chats parked with a turn or go-on note the host still has to send. */
  private readonly owed = new Set<string>();
  private readonly queue: ResumeQueue;
  /** Chats parked while no entry was usable (or past the switch cap), resumed when the earliest one frees up. */
  private readonly parking: ChatParking;
  private readonly turns: TurnResults;
  /** The one note after a turn that broke off with work done. */
  private readonly goOn: GoOn;
  private readonly timers: ResumeTimers;
  private readonly now: () => number;
  private disposed = false;
  private kept: KeptMessages | null = null;
  /** The one real call through an entry before a 401/403 marks it. */
  private readonly probes: ProbeGate;
  private readonly notices: SwitchNotices;

  constructor(private readonly d: FailoverDeps & { chats?: ChatRefusals }) {
    this.timers = d.timers ?? REAL_TIMERS;
    this.now = d.now ?? Date.now;
    this.probes = new ProbeGate({ probe: d.probe, log: d.log, now: this.now });
    this.notices = new SwitchNotices({ ...d, now: this.now });
    this.blocks = new ModelBlocks(d.port);
    const reg = d.registry;
    this.goOn = new GoOn({ registry: reg, timers: this.timers, delayMs: d.retryDelayMs ?? TURN_RETRY_DELAY_MS, moving: (id) => this.handling.has(id) || this.parking.has(id), hold: (id) => this.hold(id, "note"), log: d.log });
    const noting = { list: () => reg.list(), lastTurnUuid: (id: string) => reg.lastTurnUuid(id), childStderr: (id: string) => reg.childStderr(id), resendTurn: (id: string, uuid?: string) => reg.resendTurn(id, uuid), noteTurn: this.goOn.noteTurn.bind(this.goOn) };
    this.turns = new TurnResults({ registry: noting, port: d.port, now: this.now, log: d.log, timers: this.timers, retryDelayMs: d.retryDelayMs, hold: (id) => this.hold(id, "turn"), unattended: d.unattended, report: d.report, onTransient: (id, cls, resendable) => this.guard(id, "moving off a failing connection", () => this.onTransient(id, cls, resendable)) });
    const check = this.probes.enabled ? (e: ConnEntry) => this.probes.check(e).then((v) => v === "ok") : undefined;
    this.parking = new ChatParking({ registry: d.registry, port: d.port, timers: this.timers, now: this.now, log: d.log, check, usable: (p) => this.notices.usable(p), pick: (id, o) => this.pickFor(id, { ...o, avoid: this.blocked(id) }), resume: (jobs, entry, owner, heal) => this.resumeParked(jobs, entry, owner, heal) });
    const resume = { ...d, now: this.now, pick: (id: string) => this.pickFor(id), disposed: () => this.disposed, accepted: this.accepted, resent: this.resent, park: (job: Job, until: string | null) => this.parking.park(job, until) };
    this.queue = new ResumeQueue({ timers: this.timers, random: d.random, stopped: () => this.disposed, run: (job) => (this.leftBehind(job.id) ? Promise.resolve() : job.refused && this.kept?.keeps(job.id) ? this.resumeKept(job) : resumeJob(resume, job)).finally(() => this.handling.delete(job.id)) });
  }

  /** True when `id` went on in a new chat: it is not started again, and shows no resume time. */
  private leftBehind(id: string): boolean {
    const rec = this.d.registry.list().find((m) => m.id === id);
    if (!rec?.continuedIn) return false;
    // Stopping a chat without a process only drops its resume time.
    if (rec.pid === null) void this.d.registry.stop(id, "connection").catch((err: unknown) => this.d.log(`manager ${id}: clearing its resume time failed: ${msg(err)}`));
    return true;
  }

  /** True while `id` waits for a connection with a send the host promised: the owner's later messages wait behind it. */
  owes(id: string): boolean {
    return this.owed.has(id) && (this.parking.has(id) || this.handling.has(id)) && this.d.registry.list().find((m) => m.id === id)?.exit?.reason === "connection";
  }

  /**
   * A resend or go-on note is due and a pause leaves the sleeping chat no connection: it is parked like any other switch,
   * and the resume sends it (the turn again, else the note).
   */
  private hold(id: string, what: "turn" | "note"): boolean {
    const rec = this.d.registry.list().find((m) => m.id === id);
    const why = rec?.exit?.reason;
    if (!rec || rec.pid !== null || !rec.exit || !(why === "reaped" || why === "host-stop" || why === "host-restart")) return false;
    if (!this.d.port.list().entries.some((e) => e.paused)) return false;
    if (this.pickFor(id, { tryExhausted: true, avoid: this.blocked(id) }).entry) return false;
    if (what === "turn") (this.accepted.delete(id), this.resent.delete(id));
    else this.resent.set(id, this.d.registry.lastTurnUuid(id) ?? ""); // it did work: never this turn again
    this.owed.add(id);
    this.d.registry.recordExit(id, { exit: { ...rec.exit, reason: "connection" } });
    this.parking.park({ id, from: rec.conn?.name ?? "the previous connection", why: "paused" }, null);
    return true;
  }

  /** Every host event goes through here (host.wiring.ts `onEvent`); only chat events of a manager matter. */
  onEvent(e: HostEvent): void {
    if (e.type !== "ev" || this.disposed) return;
    const id = e.managerId;
    const ev = e.ev as UiEvent;
    if (this.parking.leave(id)) this.d.log(`manager ${id}: running again (resumed by hand); no longer waiting for a connection`);
    this.turns.note(id, ev);
    this.limits.progressed(id, ev);
    if (ev.type === "rate_limit") {
      const connId = this.connIdOf(id);
      if (connId) this.limits.reading(connId, ev);
    } else if (ev.type === "user" && ev.uuid && ev.uuid === this.d.registry.lastTurnUuid(id)) this.accepted.set(id, ev.uuid);
    else if (ev.type === "turn_end") (this.guard(id, "recording the turn result", () => this.onTurnEnd(id, ev)), this.limits.turnEnded(id, !ev.isError));
    if (ev.type !== "retry" && !(ev.type === "message" && ev.error)) return;
    const connId = this.connIdOf(id);
    const seen = failureOf(ev, connId ? this.limits.resetOf(connId) : undefined);
    if (seen) this.guard(id, "failing over", () => (seen.failure.kind === "rate_limit" ? this.onRateLimit(id, ev, seen) : this.onFailure(id, seen)));
  }

  /** A 429: a used-up quota moves at once; a brief limit stays, with Claude Code's retries or the turn sent again. */
  private onRateLimit(id: string, ev: UiEvent, seen: SeenFailure): void {
    if (this.handling.has(id)) return; // the same child's later retries
    const rec = this.running(id);
    const entry = rec?.conn?.id ? this.d.port.list().entries.find((e) => e.id === rec.conn!.id) : undefined;
    if (!rec || !entry) return;
    const d = this.limits.decide(id, ev, seen, this.now(), this.d.random);
    if (d.quota) this.guard(id, "saving the quota reading", () => this.d.port.noteQuota(entry, d.quota!));
    const reset = !!(d.quota?.resetsAt ?? (d.seen.failure.kind === "rate_limit" && d.seen.failure.resetsAt));
    this.d.log(`manager ${id}: 429 on ${entry.name}: attempt ${d.attempt}, delay ${d.delayMs} ms, reset time ${reset ? "yes" : "no"}: ${d.action === "resend" ? "stay, send the turn again" : d.action}`);
    if (d.action === "move") return this.onFailure(id, d.seen);
    if (d.action !== "resend" || rec.mode === "terminal") return;
    this.turns.again(id, {
      delayMs: d.delayMs,
      first: d.attempt === 0,
      cause: `Claude connection ${entry.name} is limiting requests for the moment`,
      giveUp: (worked) => this.guard(id, "failing over", () => {
        if (worked) this.resent.set(id, this.d.registry.lastTurnUuid(id) ?? ""); // never run its work twice
        this.onFailure(id, d.seen);
      }),
    });
  }

  useKept(kept: KeptMessages): void {
    this.kept = kept;
  }

  /** True while `id` is being switched or waits for a connection. */
  holds(id: string): boolean {
    return this.handling.has(id) || this.parking.has(id);
  }

  /**
   * `id` was refused as "too long" though it is not: move this chat alone off this connection, or wait, marking nothing.
   * False: nothing to move.
   */
  refusedTooLong(id: string): boolean {
    if (this.holds(id)) return true;
    const rec = this.running(id);
    const entry = rec?.conn?.id ? this.d.port.list().entries.find((e) => e.id === rec.conn!.id) : undefined;
    if (!rec || !entry || rec.mode === "terminal") return false;
    this.guard(id, "noting the refusing connection", () => this.d.chats?.noteSizeRefusal(id, entry)); // before the pick: it avoids this one
    this.away(id, rec, entry, { from: fromRef(rec.conn!), cls: "api", why: "failing", cause: "refused", refused: true, keepPick: true }, null);
    return true;
  }

  private async resumeKept(job: Job): Promise<void> {
    const { id } = job;
    const rec = this.d.registry.list().find((m) => m.id === id);
    if (this.disposed || !rec || rec.pid !== null || rec.exit?.reason !== "connection") return;
    try {
      const pick = this.pickFor(id);
      if (!pick.entry) return this.parking.park(job, pick.waitUntil); // as resumeJob: the target was paused or marked meanwhile
      this.d.log(`manager ${id}: ${await this.kept!.send(id)} refused message(s) sent again`);
    } catch (err) {
      this.d.log(`manager ${id}: sending its refused message again failed: ${msg(err)}`);
    }
  }

  /** How many chats wait for a usable connection (the recheck looks at exhausted entries early only then). */
  get waiting(): number {
    return this.parking.size;
  }

  private connIdOf(id: string): string | null {
    return this.d.registry.list().find((m) => m.id === id)?.conn?.id ?? null;
  }

  private modelOf(id: string): string | undefined {
    return this.d.registry.list().find((m) => m.id === id)?.model;
  }

  /** Entry ids `id` has no model access on (connection.blocks.ts). */
  private blocked(id: string): string[] {
    return this.blocks.avoid(id, this.modelOf(id));
  }

  /** The pick for `id`'s chat: the registry's (its own target, vision, size refusals), with `o.avoid` on top. */
  private pickFor(id: string, o: PickOptions = {}): ConnPick {
    let own: ConnPick | undefined;
    this.guard(id, "picking for the chat", () => (own = this.d.chats?.pickFor(id, o)));
    return own ?? this.d.port.pick(new Date(this.now()), { ...o, avoid: [...(o.avoid ?? []), ...this.extraAvoid(id)] });
  }

  /** The wiring's extra avoid (vision caps): an unexpected error means no avoid, so a turn can always fail over. */
  private extraAvoid(id: string): string[] {
    try {
      return this.d.extraAvoid?.(id) ?? [];
    } catch (err) {
      this.d.log(`manager ${id}: extra avoid check failed, ignoring it: ${msg(err)}`);
      return [];
    }
  }

  /**
   * The owner paused the connection chats run on and no other is usable: each stops once quiet (now, at its turn's end,
   * or when its helpers and shells are done) and sleeps like a reaped chat: nothing is unfinished, so no turn follows.
   * With another usable one, the registry's hot swap moves them instead.
   */
  paused(ids: readonly string[] = this.d.registry.list().map((m) => m.id)): void {
    for (const id of ids) this.guard(id, "leaving a paused connection", () => this.leavePaused(id));
  }

  private leavePaused(id: string): void {
    if (this.handling.has(id) || this.parking.has(id)) return;
    const rec = this.running(id);
    const entry = rec?.conn?.id ? this.d.port.list().entries.find((e) => e.id === rec.conn!.id) : undefined;
    if (!rec || rec.mode === "terminal" || !entry?.paused) return;
    if (this.pickFor(id, { avoid: this.blocked(id) }).entry) return;
    void this.d.registry.stopWhenQuiet(id, "reaped")
      .catch((err: unknown) => this.d.log(`manager ${id}: stopping on a paused connection failed: ${msg(err)}`));
  }

  /** The owner's Test of entry `entryId` went through: its model-access blocks go, and parked chats resume. */
  tested(entryId: string): number {
    this.blocks.cleared(entryId);
    return this.release(true);
  }

  /**
   * Host start: chats a previous run stopped for a switch (exit reason "connection", still no child) are taken up again,
   * resumed now when an entry is usable, else when the earliest one frees up.
   */
  boot(): void {
    for (const m of this.d.registry.list()) {
      if (m.pid !== null || m.exit?.reason !== "connection") continue;
      const cls = m.lastError?.class;
      const refused = m.lastError?.message.includes(REFUSED_IT) ? { refused: true as const } : {};
      this.parking.add({ id: m.id, from: m.conn?.name ?? "the previous connection", why: cls === "rate_limit" ? "rate-limited" : cls === "billing" ? "out of balance" : cls === "auth" ? "rejected" : "failing", ...refused });
    }
    if (this.parking.size) this.release(false);
    this.goOn.boot();
  }

  /**
   * Resumes the parked chats (connection.park.ts). `owner`: after the owner fixed the list or picked (connections.apply,
   * connections.use), with the pick as it stands; else (timer, boot) the top usable entry becomes current. Returns how many.
   */
  release(owner: boolean, heal = false): number {
    return this.parking.release(owner, heal);
  }

  /**
   * The released chats: a timed (or `heal`) release announces it, a timed one also makes the pick current; each is queued.
   * A refused chat does neither, and one that stays off a connection never changes the current pick.
   */
  private resumeParked(jobs: Job[], entry: ConnEntry, owner: boolean, heal: boolean): void {
    const others = jobs.filter((j) => !j.refused);
    const movers = others.filter((j) => !this.d.chats?.detoured(j.id));
    if (!owner && movers.length) this.guard("-", "saving the current connection", () => this.d.port.setCurrent(entry.id));
    // a heal is told only after an announced all-out (not a capped chat's park)
    if (others.length) {
      const ended = this.notices.outageEnded();
      if ((!owner && movers.length) || ((!owner || heal) && ended)) {
        this.notices.emit({ kind: this.notices.toTop(entry, null) ? "back-to-primary" : "switch", cause: "429", from: null, to: this.notices.ref(entry), managers: others.map((j) => j.id), workers: [] });
      }
    }
    for (const job of jobs) {
      // released on `entry`, its spawn goes there too
      if (job.refused || this.d.chats?.detoured(job.id)) this.guard(job.id, "noting the chat's connection", () => this.d.chats?.notePick(job.id, entry));
      this.handling.add(job.id);
      this.queue.push(job);
    }
  }

  /** `lastTurnOk` / `lastError` from a finished turn; a turn the failover is switching reports itself. */
  private onTurnEnd(id: string, ev: Extract<UiEvent, { type: "turn_end" }>): void {
    const connId = this.connIdOf(id);
    const entry = connId ? this.d.port.list().entries.find((e) => e.id === connId) : undefined;
    if (!this.turns.end(id, ev, entry, this.handling.has(id) || this.parking.has(id))) return;
    this.switches.delete(id);
    if (entry) (this.serverFails.delete(entry.id), this.blocks.ok(id, entry, this.modelOf(id)));
    if (entry && this.parking.size) this.release(true, true); // a turn went through: parked chats go now, and the heal is told
    this.paused([id]);
  }

  /** Clears the timers; later events and fires are ignored (host shutdown). */
  dispose(): void {
    this.disposed = true;
    this.probes.dispose();
    this.parking.dispose();
    this.turns.dispose();
    this.goOn.dispose();
  }

  /**
   * A real failure on `id`'s child. 401/403 first re-reads the saved list: when the next spawn would use another token
   * than the failing one (the owner replaced it, or the child ran on an env token), nothing is marked and the chat just
   * restarts on the saved one. Otherwise a 401/403 gets one real call through the entry (`confirm`): ok, nothing is
   * marked and the turn runs again on it; unknown (network), nothing is marked and the chat moves on as for a transient
   * failure; failed, the entry is marked and the chat moves to the next usable entry with another token, else is parked.
   */
  private onFailure(id: string, seen: SeenFailure, verdict?: ProbeVerdict): void {
    this.limits.moved(id);
    const cls = seen.failure.kind === "rate_limit" ? "rate_limit" : seen.failure.kind === "billing" ? "billing" : "auth";
    if (this.handling.has(id)) return; // the same child's later retries
    const rec = this.running(id);
    if (!rec) return;
    const port = this.d.port;
    const at = new Date(this.now());
    const why = cls === "rate_limit" ? "rate-limited" : cls === "billing" ? "out of balance" : verdict === "unknown" ? "failing" : "rejected";
    const conn = rec.conn!;
    const from = fromRef(conn);
    const f: Failed = { from, cls, why, cause: seen.cause, ...(seen.limit ? { limit: seen.limit } : {}) };
    this.turns.seen(id, { class: cls, message: `Claude connection ${from.name} ${VERB[why]} the request (${seen.cause})` });
    const saved = cls !== "rate_limit" ? this.notices.usable(this.pickFor(id)).entry : null; // as its next spawn
    if (saved !== null && (saved.id !== conn.id || port.fp(saved) !== conn.fp)) { // replaced meanwhile: nothing to mark
      if (conn.id) this.limits.forget(conn.id); // its reading belonged to the old token
      this.notices.emit({ kind: "switch", cause: seen.cause, from, to: this.notices.ref(saved), ...this.notices.moved(conn.id) });
      return this.move(id, rec, { ...f, to: saved, waitUntil: null, replaced: true });
    }
    const entry = conn.id ? port.list().entries.find((e) => e.id === conn.id) : undefined;
    if (!entry) return;
    if (seen.failure.kind === "rejected" && this.probes.enabled && !entry.paused && verdict === undefined) return this.confirm(id, entry, seen);
    if (verdict === "ok") { // the entry works (its check pings the default model): this chat, on its model, may not
      const keep = this.d.chats?.detoured(id) && port.pick(at).entry?.id !== entry.id ? { keepPick: true as const } : {};
      if (!this.blocks.refused(id, entry, rec.model)) return this.move(id, rec, { ...f, ...keep, to: entry, waitUntil: null, working: true });
      f.detail = "again, although a check went through: likely no access to this chat's model";
      return this.away(id, rec, entry, f, null); // blocked, never marked: a recheck ping would clear a mark and loop
    }
    this.turns.result(entry, { ok: false, errorClass: cls });
    this.limits.forget(entry.id);
    this.away(id, rec, entry, f, verdict === "unknown" ? null : seen.failure);
  }

  /**
   * A transient failure (5xx, overloaded, network, timeout) whose one resend on the same connection failed too
   * (connection.turns.ts): the chat moves to another token. A 5xx marks the entry only from its SERVER_FAILS_BEFORE_MARK-th
   * such spell (exhausted, with backoff); a network error never marks: it says nothing about the token.
   */
  private onTransient(id: string, cls: TurnErrorClass, resendable: boolean): void {
    if (this.handling.has(id) || this.parking.has(id)) return;
    const rec = this.running(id);
    const entry = rec?.conn?.id ? this.d.port.list().entries.find((e) => e.id === rec.conn!.id) : undefined;
    if (!rec || !entry) return;
    if (!resendable) this.resent.set(id, this.d.registry.lastTurnUuid(id) ?? ""); // the resume sends the note, never this turn again
    const server = !NETWORK_CLASSES.has(cls);
    const strikes = server ? (this.serverFails.get(entry.id) ?? 0) + 1 : 0;
    if (server) this.serverFails.set(entry.id, strikes);
    const failure: ConnFailure | null = strikes >= SERVER_FAILS_BEFORE_MARK ? { kind: "server" } : null;
    this.away(id, rec, entry, { from: fromRef(rec.conn!), cls: server ? "server" : "network", why: "failing", cause: server ? "5xx" : "timeout" }, failure);
  }

  /** Marks `entry` (none for a null `failure`) and moves the chat to the next usable entry with another token, else parks it. */
  private away(id: string, rec: ManagerRecord, entry: ConnEntry, f: Failed, failure: ConnFailure | null): void {
    const port = this.d.port;
    const at = new Date(this.now());
    const first = port.pick(at).entry?.id === entry.id; // no chat moved off `entry` yet: an unmarked move is announced once
    const marked = failure ? port.mark(entry, failure, at) : null;
    // A duplicate of the route fails alike. A refused chat goes where its spawn will: the current pick unless it avoids that.
    const pick = this.notices.usable(this.pickFor(id, { fromTop: !f.refused, skipSame: entry, avoid: this.blocked(id) }));
    const to = pick.entry;
    if (!f.refused && (marked || (!failure && first && to))) this.notices.emit({ kind: marked && (f.why === "rejected" || f.why === "out of balance") ? "dead" : this.notices.toTop(to, entry.id) ? "back-to-primary" : "switch", cause: f.cause, from: f.from, to: to ? this.notices.ref(to) : null, ...this.notices.moved(entry.id), ...(f.limit?.busy ? { busy: true } : {}), ...(f.limit?.usedPct !== undefined ? { usedPct: f.limit.usedPct } : {}) });
    if (!to && !f.refused) this.notices.allOut(f.from, f.cause, entry.id); // one chat's refusal says nothing about the rest
    // A chat that stays off a connection and fails elsewhere than the current pick is on a way of its own.
    const keep = !first && this.d.chats?.detoured(id) ? { keepPick: true as const } : {};
    this.move(id, rec, { ...f, ...keep, to, waitUntil: pick.waitUntil });
  }

  /** Stops the chat and resumes it on `to` through the queue; with none, or past the switch cap, it is parked. */
  private move(id: string, rec: ManagerRecord, m: Failed & { to: ConnEntry | null; waitUntil: string | null; replaced?: boolean; working?: boolean }): void {
    if (rec.mode === "terminal") return; // the owner restarts it (health: "Restart with <next>")
    const port = this.d.port;
    let { to, waitUntil } = m;
    const paused = port.list().entries.some((e) => e.paused);
    if (!to) waitUntil ??= m.limit?.resetsAt ?? null; // the failed entry's own reset: the pick skipped it
    // The cap stops ping-pong between entries within one turn. Capped, or with none usable, the chat is parked for the
    // earliest reset or the next recheck, never left with a dead turn nothing resumes.
    const n = (this.switches.get(id) ?? 0) + (to ? 1 : 0);
    const capped = !!to && n > Math.max(1, port.list().entries.length);
    if (capped) [to, waitUntil] = [null, this.parking.earliestReset(new Date(this.now()))];
    else this.switches.set(id, n);
    this.handling.add(id);
    if (to && !m.replaced && !m.keepPick) this.guard(id, "saving the current connection", () => port.setCurrent(to!.id));
    // With the current pick kept, the spawn learns the target from the chat's own record.
    if (!m.replaced) this.guard(id, "noting the chat's connection", () => this.d.chats?.notePick(id, m.keepPick ? to : null));
    const job: Job = { id, from: m.from.name, why: m.why, ...(m.refused ? { refused: true as const } : {}) };
    const failed = `Claude connection ${m.from.name} ${VERB[m.why]} the request (${m.cause}${m.detail ? `, ${m.detail}` : ""})`;
    const parked = capped ? `Claude connections failed ${n - 1} times this turn` : m.why === "failing" ? "No other Claude connection answers" : paused ? "No Claude connection is usable (paused or used up)" : "Every Claude connection is exhausted";
    const later = m.why === "failing" ? "this chat resumes by itself when one answers" : "replace a token in Settings › Claude › Connections";
    const used = m.limit?.usedPct === undefined ? "" : `${m.limit.usedPct}% of ${m.from.name}'s quota is used; too little is left for this request. `;
    const until = m.limit?.resetsAt ? Date.parse(m.limit.resetsAt) : null;
    const refused = `Claude connection ${m.from.name} ${REFUSED_IT} ${to ? `switches to ${to.name}` : "waits"} and sends it again by itself`;
    this.turns.error(id, m.refused ? { class: m.cls, message: refused, retrying: !!to } : to
      ? { class: m.cls, message: m.working ? `${failed}; it answers a check, so the turn runs again` : plainMove(m.cause, m.from.name, to.name, { ...m.limit, until }), retrying: true }
      : { class: m.cls, message: m.cls === "billing" && !capped ? balanceWait(m.from.name, waitUntil) : waitUntil ? `${used}${parked}; this chat resumes at ${waitUntil}` : `${capped || m.why === "failing" ? parked : paused ? "No Claude connection is usable (paused or rejected)" : "Every Claude connection was rejected"}${m.detail ? ` (${m.from.name}: ${m.detail})` : ""}; ${later}` });
    this.d.log(`manager ${id}: connection ${job.from} ${m.why}; stopping to switch`);
    void this.d.registry.stop(id, "connection")
      .then(() => (to ? this.queue.push(job) : (this.handling.delete(id), this.parking.park(job, waitUntil))))
      .catch((err: unknown) => {
        this.handling.delete(id);
        this.d.log(`manager ${id}: stopping for a connection switch failed: ${msg(err)}`);
      });
  }

  /** `id`'s record while its child runs on a list entry; settings:* or env (Bedrock/Vertex) can't switch: null. */
  private running(id: string): ManagerRecord | null {
    const rec = this.d.registry.list().find((m) => m.id === id);
    const conn = rec?.conn;
    return rec && rec.pid !== null && conn && conn.source !== "env" && !conn.source.startsWith("settings:") ? rec : null;
  }

  /** A 401/403 on `entry`: one real call through it (shared by chats failing on it together), then `onFailure` decides. */
  private confirm(id: string, entry: ConnEntry, seen: SeenFailure): void {
    this.handling.add(id); // the same child's later retries wait for this answer
    void this.probes.check(entry).then((verdict) => {
      this.handling.delete(id);
      if (this.disposed) return;
      if (verdict === "ok") this.turns.result(entry, { ok: true });
      this.guard(id, "failing over", () => this.onFailure(id, seen, verdict));
    });
  }

  runningWorkers(managerId: string): WorkerView[] {
    return this.notices.runningWorkers(managerId);
  }

  private guard(id: string, what: string, fn: () => unknown): void {
    try {
      fn();
    } catch (err) {
      this.d.log(`manager ${id}: ${what} failed: ${msg(err)}`);
    }
  }
}
