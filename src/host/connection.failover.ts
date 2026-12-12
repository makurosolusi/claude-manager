import type { ConnEntry, ConnErrorClass, ConnRef, ConnSwitchCause, ConnSwitchEvent } from "../claude/connections.types.ts";
import type { UiEvent } from "./chat.events.ts";
import { hostLabel } from "../claude/connections.history.ts";
import { announce } from "./connection.announce.ts";
import { failureOf, type SeenFailure } from "./connection.failure.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import type { ResumeTimers } from "./crash.resume.ts";
import type { HostEvent, TurnError } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import type { WorkerView } from "./workers.types.ts";

// Session failover (design "Session failover"): a chat child whose connection fails for real (401/403/billing, 429) is
// stopped as "connection", its entry marked, and it resumes on the same session with the next usable entry: with a
// note when its last turn was accepted (the user replay was seen), else with that turn sent once more. Resumes run
// FIFO, at most FAILOVER_CONCURRENCY at a time, each after a 0-FAILOVER_JITTER_MS pause, so ten chats failing together
// don't hit the next connection at once. Terminal children never switch by themselves (health offers a restart).

export const FAILOVER_CONCURRENCY = 2;
export const FAILOVER_JITTER_MS = 3_000;

/** The turn a resumed chat gets when its last turn already reached Claude Code. */
export const failoverNote = (from: string, why: "rate-limited" | "rejected", to: string) =>
  `[claude-manager] Connection ${from} was ${why}; switched to ${to}. Check your last step, then continue.`;

export type FailoverRegistry = Pick<ManagerRegistry, "list" | "stop" | "recordExit" | "sendNote" | "resendTurn" | "lastTurnUuid" | "workerControl" | "noteTurn">;

export interface FailoverDeps {
  registry: FailoverRegistry;
  port: ConnectionsPort;
  /** Runs the notify command with kind "connection" (always, also while the owner watches). */
  notify: (title: string) => void;
  log: (line: string) => void;
  /** Defaults to `announce` (history line, notification, node report). */
  announce?: (ev: ConnSwitchEvent) => void;
  now?: () => number;
  timers?: ResumeTimers;
  /** 0 <= x < 1, for the jitter; defaults to Math.random. */
  random?: () => number;
}

interface Job { id: string; from: string; why: "rate-limited" | "rejected" }

const REAL_TIMERS: ResumeTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const RUNNING = new Set(["running", "stopping"]);
const HTTP_SERVER_ERROR = 500;

export class ConnectionFailover {
  /** Latest `rate_limit` reset time per manager (Claude Code sends it before the 429). */
  private readonly resets = new Map<string, string>();
  /** The last turn uuid whose user replay each manager's child printed. */
  private readonly accepted = new Map<string, string>();
  /** The uuid our own resend wrote, per manager: that turn is never resent again. */
  private readonly resent = new Map<string, string>();
  /** Switches since the manager's last good turn (capped at the entry count). */
  private readonly switches = new Map<string, number>();
  /** The worst failure seen during each manager's running turn, for `lastError` at its end. */
  private readonly turnFail = new Map<string, Omit<TurnError, "at">>();
  /** Managers stopped for a switch and not resumed yet. */
  private readonly handling = new Set<string>();
  private readonly queue: Job[] = [];
  private running = 0;
  /** Managers stopped while no entry was usable, resumed when the earliest one frees up. */
  private readonly waiting = new Map<string, Job>();
  private waitTimer: unknown = null;
  private allOutAnnounced = false;
  /** Entries whose last recorded result is ok (this host run): later good turns write nothing. */
  private readonly okRecorded = new Set<string>();
  private readonly expiryDay = new Map<string, string>();
  private readonly timers: ResumeTimers;
  private readonly now: () => number;
  private disposed = false;

  constructor(private readonly d: FailoverDeps) {
    this.timers = d.timers ?? REAL_TIMERS;
    this.now = d.now ?? Date.now;
  }

  /** Every host event goes through here (host.wiring.ts `onEvent`); only chat events of a manager matter. */
  onEvent(e: HostEvent): void {
    if (e.type !== "ev" || this.disposed) return;
    const id = e.managerId;
    const ev = e.ev as UiEvent;
    if (ev.type === "rate_limit" && ev.resetsAt) this.resets.set(id, ev.resetsAt);
    else if (ev.type === "user" && ev.uuid && ev.uuid === this.d.registry.lastTurnUuid(id)) this.accepted.set(id, ev.uuid);
    else if (ev.type === "turn_end") this.guard(id, "recording the turn result", () => this.onTurnEnd(id, ev.isError));
    else if (ev.type === "retry" && (ev.status ?? 0) >= HTTP_SERVER_ERROR && !this.turnFail.has(id)) {
      this.turnFail.set(id, { class: "server", message: `Claude API answered ${ev.status} (${ev.error}); Claude Code retries by itself` });
    }
    const seen = failureOf(ev, this.resets.get(id));
    if (seen) this.guard(id, "failing over", () => this.onFailure(id, seen));
  }

  /** `lastTurnOk` / `lastError` from a finished turn; a turn the failover is switching reports itself. */
  private onTurnEnd(id: string, isError: boolean): void {
    const fail = this.turnFail.get(id);
    this.turnFail.delete(id);
    if (this.handling.has(id) || this.waiting.has(id)) return;
    const connId = this.d.registry.list().find((m) => m.id === id)?.conn?.id;
    if (!isError) {
      this.switches.delete(id);
      if (connId) this.recordResult(connId, { ok: true });
      return this.d.registry.noteTurn(id, { ok: true });
    }
    if (connId && fail?.class === "server") this.recordResult(connId, { ok: false, errorClass: "server" });
    this.d.registry.noteTurn(id, { ok: false, error: { ...(fail ?? { class: "unknown", message: "the turn ended with an error" }), at: new Date(this.now()).toISOString() } });
  }

  /** The latest real call result of an entry (state file); a run of good turns writes once. */
  private recordResult(entryId: string, outcome: { ok: true } | { ok: false; errorClass: ConnErrorClass }): void {
    if (outcome.ok && this.okRecorded.has(entryId)) return;
    const entry = this.d.port.list().entries.find((e) => e.id === entryId);
    if (!entry) return;
    this.guard("-", "recording the connection result", () => this.d.port.result(entry, outcome, new Date(this.now())));
    if (outcome.ok) this.okRecorded.add(entryId);
    else this.okRecorded.delete(entryId);
  }

  private turnError(id: string, e: Omit<TurnError, "at">): void {
    this.guard(id, "recording the turn error", () => this.d.registry.noteTurn(id, { ok: false, error: { ...e, at: new Date(this.now()).toISOString() } }));
  }

  /** Clears the timers; later events and fires are ignored (host shutdown). */
  dispose(): void {
    this.disposed = true;
    if (this.waitTimer !== null) this.timers.clear(this.waitTimer);
    this.waitTimer = null;
  }

  /**
   * A real failure on `id`'s child. 401/403 first re-reads the saved list: when the next spawn would use another token
   * than the failing one (the owner replaced it, or the child ran on an env token), nothing is marked and the chat just
   * restarts on the saved one. Otherwise the entry is marked and the chat moves to the next usable entry from the top.
   */
  private onFailure(id: string, seen: SeenFailure): void {
    const cls = seen.failure.kind === "rate_limit" ? "rate_limit" : seen.failure.kind === "billing" ? "billing" : "auth";
    if (this.handling.has(id)) return; // the same child's later retries
    const rec = this.d.registry.list().find((m) => m.id === id);
    const conn = rec?.conn;
    if (!rec || rec.pid === null || !conn || conn.source.startsWith("settings:")) return; // settings: a switch can't help (health says so)
    const port = this.d.port;
    const at = new Date(this.now());
    const why = cls === "rate_limit" ? "rate-limited" : "rejected";
    const auth = cls !== "rate_limit";
    const from: ConnRef = { id: conn.id ?? "env", name: conn.name ?? "the environment token", fp: conn.fp };
    const saved = auth ? port.pick(at).entry : null;
    const replaced = saved !== null && (saved.id !== conn.id || port.fp(saved) !== conn.fp);
    let to: ConnEntry | null = saved;
    let waitUntil: string | null = null;
    if (replaced) this.emit({ kind: "switch", cause: seen.cause, from, to: this.ref(saved!), ...this.moved(conn.id) });
    else {
      const entry = conn.id ? port.list().entries.find((e) => e.id === conn.id) : undefined;
      if (!entry) return void this.turnFail.set(id, { class: cls, message: `Claude connection ${from.name} ${why} the request (${seen.cause})` });
      this.recordResult(entry.id, { ok: false, errorClass: cls });
      const marked = port.mark(entry, seen.failure, at);
      const pick = port.pick(at, { fromTop: true });
      [to, waitUntil] = [pick.entry, pick.waitUntil];
      if (marked) this.emit({ kind: auth ? "dead" : "switch", cause: seen.cause, from, to: to ? this.ref(to) : null, ...this.moved(entry.id) });
      if (!to) this.announceAllOut(from, seen.cause, entry.id);
    }
    this.turnFail.set(id, { class: cls, message: `Claude connection ${from.name} ${why} the request (${seen.cause})` });
    if (rec.mode === "terminal") return; // the owner restarts it (health: "Restart with <next>")
    const n = (this.switches.get(id) ?? 0) + 1;
    if (n > Math.max(1, port.list().entries.length)) return this.d.log(`manager ${id}: ${n - 1} connection switches this turn; leaving the error to the owner`);
    this.switches.set(id, n);
    this.handling.add(id);
    if (to && !replaced) this.guard(id, "saving the current connection", () => port.setCurrent(to!.id));
    const job: Job = { id, from: from.name, why };
    this.turnError(id, to
      ? { class: cls, message: `Claude connection ${from.name} ${why} the request (${seen.cause}); switching to ${to.name}`, retrying: true }
      : { class: cls, message: waitUntil ? `Every Claude connection is exhausted; this chat resumes at ${waitUntil}` : "Every Claude connection was rejected; replace a token in Settings › Claude › Connections" });
    this.d.log(`manager ${id}: connection ${job.from} ${why}; stopping to switch`);
    void this.d.registry.stop(id, "connection")
      .then(() => (to ? this.enqueue(job) : this.wait(job, waitUntil)))
      .catch((err: unknown) => {
        this.handling.delete(id);
        this.d.log(`manager ${id}: stopping for a connection switch failed: ${msg(err)}`);
      });
  }

  private enqueue(job: Job): void {
    this.queue.push(job);
    this.pump();
  }

  private pump(): void {
    while (!this.disposed && this.running < FAILOVER_CONCURRENCY && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      const jitter = Math.floor((this.d.random ?? Math.random)() * FAILOVER_JITTER_MS);
      this.timers.set(() => void this.resume(job).finally(() => {
        this.running--;
        this.pump();
      }), jitter);
    }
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

  /** No entry usable: resume every waiting chat once the earliest `until` passes (none = all rejected: the owner acts). */
  private wait(job: Job, until: string | null): void {
    this.waiting.set(job.id, job);
    this.handling.delete(job.id);
    if (until) this.armWait(until);
  }

  private armWait(until: string): void {
    if (this.waitTimer !== null) this.timers.clear(this.waitTimer);
    this.waitTimer = this.timers.set(() => this.fireWait(), Math.max(0, Date.parse(until) - this.now()));
  }

  private fireWait(): void {
    this.waitTimer = null;
    if (this.disposed) return;
    const pick = this.d.port.pick(new Date(this.now()), { fromTop: true });
    if (!pick.entry) return void (pick.waitUntil && this.armWait(pick.waitUntil));
    this.allOutAnnounced = false;
    this.guard("-", "saving the current connection", () => this.d.port.setCurrent(pick.entry!.id));
    for (const job of this.waiting.values()) {
      this.handling.add(job.id);
      this.enqueue(job);
    }
    this.waiting.clear();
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

  /** Running workers of a manager (an unknown list is logged and empty). */
  runningWorkers(managerId: string): WorkerView[] {
    try {
      return this.d.registry.workerControl(managerId).workers.list().filter((w) => RUNNING.has(w.status));
    } catch (err) {
      this.d.log(`manager ${managerId}: workers unknown for the connection view: ${msg(err)}`);
      return [];
    }
  }

  /** Once a day per entry, from EXPIRY_WARN_DAYS before its expiry date: a notification. Runs on an existing host timer. */
  expiryTick(): void {
    if (this.disposed) return;
    const now = new Date(this.now());
    const day = now.toISOString().slice(0, 10);
    for (const w of this.d.port.expiry(now)) {
      if (this.expiryDay.get(w.id) === day) continue;
      this.expiryDay.set(w.id, day);
      const when = w.daysLeft < 0 ? `expired on ${w.expiresOn}` : w.daysLeft === 0 ? "expires today" : `expires in ${w.daysLeft} day${w.daysLeft === 1 ? "" : "s"} (${w.expiresOn})`;
      this.guard("-", "notifying an expiry", () => this.d.notify(`Claude connection ${w.name} ${when}; replace its token in Settings › Claude › Connections`));
    }
  }

  private guard(id: string, what: string, fn: () => unknown): void {
    try {
      fn();
    } catch (err) {
      this.d.log(`manager ${id}: ${what} failed: ${msg(err)}`);
    }
  }
}
