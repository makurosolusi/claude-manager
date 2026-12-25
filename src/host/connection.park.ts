import type { ConnEntry, ConnPick } from "../claude/connections.types.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import { recheckDelay } from "./connection.recheck.ts";
import type { FailoverRegistry } from "./connection.types.ts";
import type { ResumeTimers } from "./crash.resume.ts";

// Chats the session failover (connection.failover.ts) parked because no Claude connection was usable, or because a turn
// switched too often: kept here until the earliest reset, then released (a timed release one chat first). A parked
// chat's record carries the armed time as `resumeAt` (health, and the watchdog stays quiet till then).

/** Chats resumed at the same time after a switch or a release. */
export const FAILOVER_CONCURRENCY = 2;
/** Upper bound of the random pause before each resume. */
export const FAILOVER_JITTER_MS = 3_000;
/** After a timed release, how long the other parked chats wait for the first one's good turn before the next goes. */
export const FAILOVER_PROBE_GAP_MS = 60_000;

/** One chat stopped for a connection: who it was on and why that one failed (the resume note names them). */
export interface ParkJob { id: string; from: string; why: "rate-limited" | "rejected" | "out of balance" | "failing" | "paused"; refused?: true }

/** What parking needs from the failover: the registry, the list, its clock and timers, and the resume of released chats. */
export interface ParkingDeps {
  registry: Pick<FailoverRegistry, "list" | "recordExit">;
  port: ConnectionsPort;
  timers: ResumeTimers;
  now: () => number;
  log: (line: string) => void;
  /** One real call through the pick before a timed release resumes on it (true: it went through); none = resume at once. */
  check?: (entry: ConnEntry) => Promise<boolean>;
  /** The failover's pick hook (a usable pick ends an all-out spell). */
  usable: (pick: ConnPick) => ConnPick;
  /** Entry ids parked chat `id` may not resume on (the failover's model-access blocks); none when absent. */
  avoid?: (id: string) => readonly string[];
  /** Resumes `jobs` on `entry`; `owner` = released by the owner's fix or pick, not by the timer. */
  resume: (jobs: ParkJob[], entry: ConnEntry, owner: boolean, heal: boolean) => void;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** FIFO of chats to resume: at most FAILOVER_CONCURRENCY at a time, each after a 0-FAILOVER_JITTER_MS pause. */
export class ResumeQueue {
  private readonly queue: ParkJob[] = [];
  private running = 0;

  constructor(private readonly d: { timers: ResumeTimers; random?: () => number; stopped: () => boolean; run: (job: ParkJob) => Promise<void> }) {}

  /** Queues `job` and starts what the concurrency allows. */
  push(job: ParkJob): void {
    this.queue.push(job);
    this.pump();
  }

  private pump(): void {
    while (!this.d.stopped() && this.running < FAILOVER_CONCURRENCY && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      const jitter = Math.floor((this.d.random ?? Math.random)() * FAILOVER_JITTER_MS);
      this.d.timers.set(() => void this.d.run(job).finally(() => {
        this.running--;
        this.pump();
      }), jitter);
    }
  }
}

/** The parked chats of one host run and the one timer that releases them. */
export class ChatParking {
  /** Managers stopped while no entry was usable, resumed when the earliest one frees up. */
  private readonly waiting = new Map<string, ParkJob>();
  private timer: unknown = null;
  private disposed = false;
  /** Looks in a row that found no usable entry and no reset time: the backoff step of the next one. */
  private idleLooks = 0;
  /** When the armed timer fires (ms), meaningful while `timer` is set. */
  private armedAt: number | null = null;

  constructor(private readonly d: ParkingDeps) {}

  /** True while `id` is parked. */
  has(id: string): boolean {
    return this.waiting.has(id);
  }

  /** How many chats are parked. */
  get size(): number {
    return this.waiting.size;
  }

  /** Drops `id` (its child runs again, resumed by hand); true when it was parked. */
  leave(id: string): boolean {
    return this.waiting.delete(id);
  }

  /** Adds a chat without arming the timer (host start: `release` follows). */
  add(job: ParkJob): void {
    this.waiting.set(job.id, job);
  }

  /**
   * Parks a chat until `until`. None (all rejected): until the next recheck of the dead entries (1, 2, 5, then every
   * 10 min); one that goes through releases it (the recheck's `onOk`), as does the owner's fix; else the timer looks again.
   */
  park(job: ParkJob, until: string | null): void {
    this.waiting.set(job.id, job);
    const at = until ?? this.nextRecheck(); // parking never steps the backoff: only a look that found nothing does
    this.arm(this.timer !== null && this.armedAt !== null && this.armedAt < Date.parse(at) ? new Date(this.armedAt).toISOString() : at); // the earliest wins
  }

  /**
   * Resumes the parked chats. `owner`: after the owner fixed the list or picked, all of them with the pick as it stands;
   * else (timer, boot) the top usable entry, one chat first. `heal`: announce the resume though it is not timed (a good
   * turn on another chat proved the connection). Returns how many.
   */
  release(owner: boolean, heal = false): number {
    if (this.timer !== null) this.d.timers.clear(this.timer);
    this.timer = null;
    if (this.disposed || !this.waiting.size) return 0;
    // Each chat's own pick: one blocked on an entry (no access to its model there) waits for another, never resumes on it.
    const at = new Date(this.d.now());
    const picks = [...this.waiting.values()].map((job) => ({ job, pick: this.d.usable(this.d.port.pick(at, { fromTop: !owner, avoid: this.d.avoid?.(job.id) })) }));
    const entry = picks.find((p) => p.pick.entry)?.pick.entry;
    if (!entry) {
      this.arm(picks.map((p) => p.pick.waitUntil).filter((u): u is string => !!u).sort()[0] ?? this.nextRecheck());
      return 0;
    }
    this.idleLooks = 0;
    // A timed release sends one chat first: the rest follow its good turn (the failover's `onTurnEnd`) or, at the
    // latest, one per FAILOVER_PROBE_GAP_MS, so N parked chats don't each burn a turn on an entry that is still limited.
    const ready = picks.filter((p) => p.pick.entry?.id === entry.id).map((p) => p.job);
    const jobs = owner ? ready : ready.slice(0, 1);
    for (const j of jobs) this.waiting.delete(j.id);
    if (this.waiting.size) this.arm(new Date(this.d.now() + FAILOVER_PROBE_GAP_MS).toISOString());
    this.d.resume(jobs, entry, owner, heal);
    return jobs.length;
  }

  /** When the dead entries are checked again (connection.recheck.ts backoff): a parked chat with no reset time waits for that. */
  private nextRecheck(): string {
    return new Date(this.d.now() + recheckDelay(this.idleLooks)).toISOString();
  }

  /** The earliest time an exhausted entry frees up, or null when none has one (rejected entries wait for a recheck). */
  earliestReset(at: Date): string | null {
    return this.d.port.list().entries.filter((e) => !e.paused).map((e) => this.d.port.health(e, at)).filter((h) => h.status === "exhausted" && h.until).map((h) => h.until!).sort()[0] ?? null;
  }

  /** Clears the timer; later releases do nothing (host shutdown). */
  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) this.d.timers.clear(this.timer);
    this.timer = null;
  }

  /**
   * The timer fired: with a `check`, one real call through the pick goes first, and the chats resume only when it went
   * through (an unmarked entry can still be unreachable); else the timer looks again on the recheck backoff.
   */
  private async timed(): Promise<void> {
    this.idleLooks++; // the next look waits longer, unless this one resumes chats (`release` resets it)
    const at = new Date(this.d.now()); // the check goes to an entry a parked chat may use, never one it is blocked on
    const entry = this.d.check ? [...this.waiting.keys()].map((id) => this.d.port.pick(at, { fromTop: true, avoid: this.d.avoid?.(id) }).entry).find((e) => e) ?? null : null;
    if (entry && !(await this.d.check!(entry))) {
      if (!this.disposed && this.timer === null && this.waiting.size) this.arm(this.nextRecheck());
      return;
    }
    this.release(false);
  }

  /** Arms the release timer and writes its time as every parked chat's `resumeAt`. */
  private arm(until: string): void {
    if (this.timer !== null) this.d.timers.clear(this.timer);
    this.armedAt = Date.parse(until);
    this.timer = this.d.timers.set(() => (this.timer = null, void this.timed()), Math.max(0, this.armedAt - this.d.now()));
    for (const id of this.waiting.keys()) {
      const rec = this.d.registry.list().find((m) => m.id === id);
      if (!rec?.exit || rec.pid !== null) continue;
      try {
        this.d.registry.recordExit(id, { exit: rec.exit, resumeAt: until });
      } catch (err) {
        this.d.log(`manager ${id}: recording the resume time failed: ${msg(err)}`);
      }
    }
  }
}
