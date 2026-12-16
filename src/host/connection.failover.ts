import type { ConnEntry, ConnRef, ConnSwitchCause, ConnSwitchEvent } from "../claude/connections.types.ts";
import type { UiEvent } from "./chat.events.ts";
import { hostLabel } from "../claude/connections.history.ts";
import { announce } from "./connection.announce.ts";
import { failureOf, retryingSameConnection, type SeenFailure } from "./connection.failure.ts";
import { ChatParking, ResumeQueue, type ParkJob } from "./connection.park.ts";
import type { ResumeTimers } from "./crash.resume.ts";
import type { HostEvent } from "./host.types.ts";
import { TurnResults } from "./connection.turns.ts";
import type { FailoverDeps } from "./connection.types.ts";
import { runningWorkers } from "./connection.views.ts";
import type { WorkerView } from "./workers.types.ts";

// Session failover (design "Session failover"): a chat child whose connection fails for real (401/403/billing, 429) is
// stopped as "connection", its entry marked, and it resumes on the same session with the next usable entry: with a
// note when its last turn was accepted (the user replay was seen), else with that turn sent once more. Resumes run
// FIFO, at most FAILOVER_CONCURRENCY at a time, each after a 0-FAILOVER_JITTER_MS pause, so ten chats failing together
// don't hit the next connection at once. Terminal children never switch by themselves (health offers a restart).

export { FAILOVER_CONCURRENCY, FAILOVER_JITTER_MS } from "./connection.park.ts";

/** The turn a resumed chat gets when its last turn already reached Claude Code. */
export const failoverNote = (from: string, why: "rate-limited" | "rejected", to: string) =>
  `[claude-manager] Connection ${from} was ${why}; switched to ${to}. Check your last step, then continue.`;

type Job = ParkJob;

const REAL_TIMERS: ResumeTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class ConnectionFailover {
  /** Latest `rate_limit` reset time per connection id (Claude Code sends it before the 429); dropped once used. */
  private readonly resets = new Map<string, string>();
  /** The last turn uuid whose user replay each manager's child printed. */
  private readonly accepted = new Map<string, string>();
  /** The uuid our own resend wrote, per manager: that turn is never resent again. */
  private readonly resent = new Map<string, string>();
  /** Switches since the manager's last good turn (capped at the entry count). */
  private readonly switches = new Map<string, number>();
  /** Managers stopped for a switch and not resumed yet. */
  private readonly handling = new Set<string>();
  private readonly queue: ResumeQueue;
  /** Chats parked while no entry was usable (or past the switch cap), resumed when the earliest one frees up. */
  private readonly parking: ChatParking;
  private allOutAnnounced = false;
  private readonly turns: TurnResults;
  private readonly timers: ResumeTimers;
  private readonly now: () => number;
  private disposed = false;
  /** The running check per entry before a 401/403 marks it: true when the call went through. */
  private readonly probing = new Map<string, Promise<boolean>>();
  /** Aborted by `dispose`: kills a running check. */
  private readonly stop = new AbortController();

  constructor(private readonly d: FailoverDeps) {
    this.timers = d.timers ?? REAL_TIMERS;
    this.now = d.now ?? Date.now;
    this.turns = new TurnResults({ registry: d.registry, port: d.port, now: this.now, log: d.log, timers: this.timers, retryDelayMs: d.retryDelayMs, unattended: d.unattended, report: d.report });
    this.parking = new ChatParking({ registry: d.registry, port: d.port, timers: this.timers, now: this.now, log: d.log, usable: (p) => this.usable(p), resume: (jobs, entry, owner) => this.resumeParked(jobs, entry, owner) });
    this.queue = new ResumeQueue({ timers: this.timers, random: d.random, stopped: () => this.disposed, run: (job) => this.resume(job) });
  }

  /** Every host event goes through here (host.wiring.ts `onEvent`); only chat events of a manager matter. */
  onEvent(e: HostEvent): void {
    if (e.type !== "ev" || this.disposed) return;
    const id = e.managerId;
    const ev = e.ev as UiEvent;
    if (this.parking.leave(id)) this.d.log(`manager ${id}: running again (resumed by hand); no longer waiting for a connection`);
    this.turns.note(id, ev);
    if (ev.type === "rate_limit" && ev.resetsAt) {
      const connId = this.connIdOf(id);
      if (connId) this.resets.set(connId, ev.resetsAt);
    } else if (ev.type === "user" && ev.uuid && ev.uuid === this.d.registry.lastTurnUuid(id)) this.accepted.set(id, ev.uuid);
    else if (ev.type === "turn_end") this.guard(id, "recording the turn result", () => this.onTurnEnd(id, ev));
    if (ev.type !== "retry" && !(ev.type === "message" && ev.error)) return;
    const connId = this.connIdOf(id);
    const seen = failureOf(ev, connId ? this.resets.get(connId) : undefined);
    if (seen && !retryingSameConnection(ev, seen)) this.guard(id, "failing over", () => this.onFailure(id, seen));
  }

  private connIdOf(id: string): string | null {
    return this.d.registry.list().find((m) => m.id === id)?.conn?.id ?? null;
  }

  /**
   * Host start: chats a previous run stopped for a switch (exit reason "connection", still no child) are taken up again,
   * resumed now when an entry is usable, else when the earliest one frees up.
   */
  boot(): void {
    for (const m of this.d.registry.list()) {
      if (m.pid !== null || m.exit?.reason !== "connection") continue;
      this.parking.add({ id: m.id, from: m.conn?.name ?? "the previous connection", why: m.lastError?.class === "rate_limit" ? "rate-limited" : "rejected" });
    }
    if (this.parking.size) this.release(false);
  }

  /**
   * Resumes the parked chats (connection.park.ts). `owner`: after the owner fixed the list or picked (connections.apply,
   * connections.use), with the pick as it stands; else (timer, boot) the top usable entry becomes current. Returns how many.
   */
  release(owner: boolean): number {
    return this.parking.release(owner);
  }

  /** The released chats: a timed release makes the pick current and announces it; each is resumed through the queue. */
  private resumeParked(jobs: Job[], entry: ConnEntry, owner: boolean): void {
    if (!owner) {
      this.guard("-", "saving the current connection", () => this.d.port.setCurrent(entry.id));
      this.emit({ kind: this.toTop(entry, null) ? "back-to-primary" : "switch", cause: "429", from: null, to: this.ref(entry), managers: jobs.map((j) => j.id), workers: [] });
    }
    for (const job of jobs) {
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
    if (entry && this.parking.size) this.release(true); // a turn went through, so its mark is gone: parked chats go now
  }

  /** Clears the timers; later events and fires are ignored (host shutdown). */
  dispose(): void {
    this.disposed = true;
    this.stop.abort();
    this.parking.dispose();
    this.turns.dispose();
  }

  /**
   * A real failure on `id`'s child. 401/403 first re-reads the saved list: when the next spawn would use another token
   * than the failing one (the owner replaced it, or the child ran on an env token), nothing is marked and the chat just
   * restarts on the saved one. Otherwise a 401/403 gets one real call through the entry (`confirm`): when it goes
   * through (`working`), nothing is marked and the turn is sent again on it. Else the entry is marked and the chat moves
   * to the next usable entry from the top with another token; with none left, it is parked.
   */
  private onFailure(id: string, seen: SeenFailure, working?: boolean): void {
    const cls = seen.failure.kind === "rate_limit" ? "rate_limit" : seen.failure.kind === "billing" ? "billing" : "auth";
    if (this.handling.has(id)) return; // the same child's later retries
    const rec = this.d.registry.list().find((m) => m.id === id);
    const conn = rec?.conn;
    // settings:* or env (Bedrock/Vertex): the provider's error says nothing about a list token, and a switch can't help.
    if (!rec || rec.pid === null || !conn || conn.source === "env" || conn.source.startsWith("settings:")) return;
    const port = this.d.port;
    const at = new Date(this.now());
    const why = cls === "rate_limit" ? "rate-limited" : "rejected";
    const auth = cls !== "rate_limit";
    const from: ConnRef = { id: conn.id ?? "env", name: conn.name ?? "the environment token", fp: conn.fp };
    const saved = auth ? this.usable(port.pick(at)).entry : null;
    const replaced = saved !== null && (saved.id !== conn.id || port.fp(saved) !== conn.fp);
    let to: ConnEntry | null = saved;
    let waitUntil: string | null = null;
    if (replaced && conn.id) this.resets.delete(conn.id); // its reading belonged to the old token
    if (replaced) this.emit({ kind: "switch", cause: seen.cause, from, to: this.ref(saved!), ...this.moved(conn.id) });
    else {
      const entry = conn.id ? port.list().entries.find((e) => e.id === conn.id) : undefined;
      if (!entry) return this.turns.seen(id, { class: cls, message: `Claude connection ${from.name} ${why} the request (${seen.cause})` });
      if (seen.failure.kind === "rejected" && this.d.probe && working === undefined) return this.confirm(id, entry, seen);
      if (working) to = entry;
      else {
        this.turns.result(entry, { ok: false, errorClass: cls });
        const marked = port.mark(entry, seen.failure, at);
        this.resets.delete(entry.id); // used: a later 429 on this entry needs a fresh reading
        const pick = this.usable(port.pick(at, { fromTop: true, skipFp: port.fp(entry) })); // a duplicate of the token fails alike
        [to, waitUntil] = [pick.entry, pick.waitUntil];
        if (marked) this.emit({ kind: auth ? "dead" : this.toTop(to, entry.id) ? "back-to-primary" : "switch", cause: seen.cause, from, to: to ? this.ref(to) : null, ...this.moved(entry.id) });
        if (!to) this.announceAllOut(from, seen.cause, entry.id);
      }
    }
    this.turns.seen(id, { class: cls, message: `Claude connection ${from.name} ${why} the request (${seen.cause})` });
    if (rec.mode === "terminal") return; // the owner restarts it (health: "Restart with <next>")
    // The cap stops ping-pong between entries within one turn. Capped, or with none usable, the chat is parked for the
    // earliest reset, never left with a dead turn nothing resumes (it was then reaped idle and stayed suspended silently).
    const n = (this.switches.get(id) ?? 0) + (to ? 1 : 0);
    const capped = !!to && n > Math.max(1, port.list().entries.length);
    if (capped) [to, waitUntil] = [null, this.parking.earliestReset(at)];
    else this.switches.set(id, n);
    this.handling.add(id);
    if (to && !replaced) this.guard(id, "saving the current connection", () => port.setCurrent(to!.id));
    const job: Job = { id, from: from.name, why };
    const parked = capped ? `Claude connections failed ${n - 1} times this turn` : "Every Claude connection is exhausted";
    this.turns.error(id, to
      ? { class: cls, message: `Claude connection ${from.name} ${why} the request (${seen.cause}); ${working ? "it answers a check, so the turn runs again" : `switching to ${to.name}`}`, retrying: true }
      : { class: cls, message: waitUntil ? `${parked}; this chat resumes at ${waitUntil}` : `${capped ? parked : "Every Claude connection was rejected"}; replace a token in Settings › Claude › Connections` });
    this.d.log(`manager ${id}: connection ${job.from} ${why}; stopping to switch`);
    void this.d.registry.stop(id, "connection")
      .then(() => (to ? this.queue.push(job) : (this.handling.delete(id), this.parking.park(job, waitUntil))))
      .catch((err: unknown) => {
        this.handling.delete(id);
        this.d.log(`manager ${id}: stopping for a connection switch failed: ${msg(err)}`);
      });
  }

  /** A 401/403 on `entry`: one real call through it (shared by chats failing on it together), then `onFailure` decides. */
  private confirm(id: string, entry: ConnEntry, seen: SeenFailure): void {
    this.handling.add(id); // the same child's later retries wait for this answer
    let check = this.probing.get(entry.id);
    if (!check) {
      const failed = (err: unknown) => (this.d.log(`connection ${entry.id}: check before marking it rejected could not run: ${msg(err)}`), false);
      check = this.d.probe!(entry, this.stop.signal).then((r) => r.ok, failed).finally(() => this.probing.delete(entry.id));
      this.probing.set(entry.id, check);
    }
    void check.then((ok) => {
      this.handling.delete(id);
      if (this.disposed) return;
      if (ok) this.turns.result(entry, { ok: true });
      this.guard(id, "failing over", () => this.onFailure(id, seen, ok));
    });
  }

  /** Resumes on the same session (the spawn picks the current entry): the last turn once more, or the note. */
  private async resume(job: Job): Promise<void> {
    const { id } = job;
    try {
      const reg = this.d.registry;
      const rec = reg.list().find((m) => m.id === id);
      if (this.disposed || !rec || rec.pid !== null || rec.exit?.reason !== "connection") return; // resumed or stopped by someone else meanwhile
      const turn = reg.lastTurnUuid(id);
      if (turn && this.accepted.get(id) !== turn && this.resent.get(id) !== turn) {
        if (await reg.resendTurn(id)) {
          this.resent.set(id, reg.lastTurnUuid(id) ?? "");
          return this.d.log(`manager ${id}: resent its last turn on the next connection`);
        }
      }
      const to = this.d.port.pick(new Date(this.now())).entry?.name ?? "the next connection";
      reg.recordExit(id, { exit: rec.exit, note: failoverNote(job.from, job.why, to) });
      await reg.sendNote(id, crypto.randomUUID());
      this.d.log(`manager ${id}: resumed on connection ${to}`);
    } catch (err) {
      this.d.log(`manager ${id}: resume after a connection switch failed: ${msg(err)}`);
    } finally {
      this.handling.delete(id);
    }
  }

  /** True when `to` is the top of the try order (manual: the preferred entry) and `fromId` is not. */
  private toTop(to: ConnEntry | null, fromId: string | null): boolean {
    const list = this.d.port.list();
    const top = (list.mode === "manual" && list.entries.find((e) => e.id === list.preferred)) || list.entries[0];
    return !!to && to.id === top?.id && fromId !== top.id;
  }

  /** A pick that found a usable entry ends an all-out spell: the next one is announced again. */
  private usable<P extends { entry: ConnEntry | null }>(pick: P): P {
    if (pick.entry) this.allOutAnnounced = false;
    return pick;
  }

  private announceAllOut(from: ConnRef, cause: ConnSwitchCause, entryId: string): void {
    if (this.allOutAnnounced) return;
    this.allOutAnnounced = true;
    this.emit({ kind: "all-exhausted", cause, from, to: null, ...this.moved(entryId) });
  }

  private emit(e: Omit<ConnSwitchEvent, "at" | "host">): void {
    const ev: ConnSwitchEvent = { at: new Date(this.now()).toISOString(), host: hostLabel(), ...e };
    (this.d.announce ?? ((x) => announce(x, { notify: this.d.notify, log: this.d.log })))(ev);
  }

  private ref(e: ConnEntry): ConnRef {
    return { id: e.id, name: e.name, fp: this.d.port.fp(e) };
  }

  /** Running managers on entry `id` (null: on no entry) and their running workers' ids. */
  private moved(id: string | null): { managers: string[]; workers: string[] } {
    const managers = this.d.registry.list().filter((m) => m.pid !== null && (m.conn?.id ?? null) === id).map((m) => m.id);
    return { managers, workers: managers.flatMap((m) => this.runningWorkers(m).map((w) => w.taskId)) };
  }

  runningWorkers(managerId: string): WorkerView[] {
    return runningWorkers(this.d.registry, managerId, this.d.log);
  }

  private guard(id: string, what: string, fn: () => unknown): void {
    try {
      fn();
    } catch (err) {
      this.d.log(`manager ${id}: ${what} failed: ${msg(err)}`);
    }
  }
}
