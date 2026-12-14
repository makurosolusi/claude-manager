import type { ManagersSettings } from "../config/config.managers.ts";
import type { Exit } from "./chat.process.ts";
import { classify, crashHistory, crashNote, HOST_RESTART_NOTE, ringFacts } from "./crash.recovery.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ExitInfo, ManagerRegistry } from "./manager.registry.ts";
import type { NotifyKind } from "./notify.ts";

// Crash recovery wired to the registry (PLAN/10 §7.3): each child exit is classified and recorded, and a pinned manager
// that crashed mid-turn is resumed automatically after a backoff, with the crash note as its turn.

/** Injectable timers (tests drive them by hand). */
export interface ResumeTimers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

export interface ResumerDeps {
  registry: ManagerRegistry;
  settings: Pick<ManagersSettings, "crashMaxResumes" | "crashWindowMin">;
  /** Pushes the manager's current warnings to its subscribers. */
  pushHealth: (rec: ManagerRecord) => void;
  notify: (kind: NotifyKind, managerId: string) => void;
  log: (line: string) => void;
  /** True while the budget pauses this manager: no automatic resume then (it would spend past the pause). */
  paused?: (managerId: string) => boolean;
  now?: () => number;
  timers?: ResumeTimers;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const REAL_TIMERS: ResumeTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** Marks the managers that were `working` when the previous host run ended: suspended, with the host-restart note. */
export function markHostRestarts(reg: ManagerRegistry, now = new Date()): void {
  for (const [id, was] of reg.bootStatus) {
    if (was !== "working" || reg.bootHandoffs.has(id)) continue; // a handed-off child carries on: nothing was cut
    const reason = classify(null, { turnRunning: true, openCalls: [], pendingApprovals: 0 });
    const exit = { code: null, signal: null, at: now.toISOString(), reason, detail: "the host stopped while it was working" };
    reg.recordExit(id, { exit, status: "suspended", note: HOST_RESTART_NOTE });
  }
}

/**
 * Classifies every child exit (a `budget` stop excepted: never resumed) and schedules the automatic resume of a pinned manager that crashed (`crash`, not unsafe
 * and not a loop) while a turn was open. The registry cancels a pending resume on send, resume, stop, forget and unpin.
 */
export class CrashResumer {
  private readonly pending = new Map<string, unknown>();
  private readonly now: () => number;
  private readonly timers: ResumeTimers;
  /** Set by `dispose`: the children stopping at host shutdown are neither classified nor resumed. */
  private disposed = false;

  constructor(private readonly d: ResumerDeps) {
    this.now = d.now ?? Date.now;
    this.timers = d.timers ?? REAL_TIMERS;
    d.registry.onChildExit((m, exit, info) => this.onExit(m, exit, info));
    d.registry.onResumeCancel((id) => this.cancel(id));
  }

  /** Clears every pending timer and ignores later exits and fires (host shutdown). */
  dispose(): void {
    this.disposed = true;
    for (const h of this.pending.values()) this.timers.clear(h);
    this.pending.clear();
  }

  private onExit(m: ManagerRecord, exit: Exit, info: ExitInfo): void {
    const reg = this.d.registry;
    const base = m.exit;
    if (this.disposed || !base || base.reason === "owner" || base.reason === "reaped" || base.reason === "host-restart" || base.reason === "connection") return; // our own stops (a connection stop resumes through connection.failover.ts)
    // A budget stop is never resumed, and keeps its reason (classify would read the clean stop as `owner`).
    if (base.reason === "budget") return this.d.pushHealth(m);
    const facts = { turnRunning: info.turnOpen, openCalls: info.openCalls, pendingApprovals: info.pendingApprovals, sent: info.sent };
    const ring = ringFacts(info.ring.snapshot());
    let reason = classify(exit, { ...facts, ...ring, ...(info.initSeen ? { initSeen: true } : {}) });
    if (reason === "owner") return void reg.recordExit(m.id, { exit: { ...base, reason }, status: "suspended" });
    if (reason === "bg-session") return this.d.pushHealth(m);
    const now = this.now();
    let restarts = m.restarts;
    let note: string | undefined;
    let delayMs: number | null = null;
    if (reason === "crash" || reason === "crash-unsafe") {
      const h = crashHistory(m.restarts, now, this.d.settings);
      restarts = h.restarts;
      if (h.loop) reason = "crash-loop";
      // A terminal child has no open calls to inspect, so it gets no automatic resume: the owner taps Resume.
      else if (reason === "crash" && m.pinned && info.turnOpen && m.mode !== "terminal" && !this.d.paused?.(m.id)) delayMs = h.delayMs;
      note = crashNote(info.ring, info.openCalls, new Date(now));
    }
    const idle = reason === "crash" && !info.turnOpen;
    const resumeAt = delayMs === null ? undefined : new Date(now + delayMs).toISOString();
    const signedOut = reason === "startup-failed" && ring.authFailure;
    const rec = reg.recordExit(m.id, { exit: { ...base, reason, ...(signedOut ? { problem: "signed-out" as const } : {}) }, restarts, status: idle ? "suspended" : "exited", note, resumeAt });
    if (delayMs !== null) this.schedule(m.id, base.at, delayMs);
    this.d.pushHealth(rec);
    this.d.notify(reason === "crash-loop" ? "crash_loop" : "crash", m.id);
  }

  private schedule(id: string, exitAt: string, delayMs: number): void {
    this.clear(id);
    this.pending.set(id, this.timers.set(() => this.fire(id, exitAt), delayMs));
  }

  /** Resumes only when nothing happened since the crash: still pinned, still no child, the same exit. */
  private fire(id: string, exitAt: string): void {
    this.pending.delete(id);
    const reg = this.d.registry;
    const rec = reg.list().find((m) => m.id === id);
    if (this.disposed || !rec || !rec.pinned || rec.pid !== null || rec.exit?.at !== exitAt) return;
    // The budget paused it during the backoff: the owner resumes by hand once the budget allows. `resumeAt` goes too, or
    // the health card keeps showing "resuming in 0 s".
    if (this.d.paused?.(id)) {
      this.d.log(`manager ${id}: automatic resume skipped, the budget is paused`);
      reg.dropResume(id);
      return this.pushCurrent(id);
    }
    this.d.log(`manager ${id}: resuming automatically after a crash (${rec.restarts.length}/${this.d.settings.crashMaxResumes})`);
    void reg.sendNote(id, crypto.randomUUID())
      .catch((err: unknown) => this.d.log(`manager ${id}: automatic resume failed: ${msg(err)}`))
      .finally(() => this.pushCurrent(id));
  }

  /**
   * Autopilot's resume of a pinned chat manager without a child: its pending note as the turn, else a plain resume.
   * `count` adds it to the crash history, so it counts toward the crash-loop limit. False (nothing started) when the
   * host is closing, the manager is gone, unpinned, running, terminal-mode or budget-paused, the history is a loop, or
   * the resume failed (logged).
   */
  async wake(id: string, why: string, count: boolean): Promise<boolean> {
    const reg = this.d.registry;
    const rec = reg.list().find((m) => m.id === id);
    if (this.disposed || !rec || !rec.pinned || rec.pid !== null || rec.mode === "terminal" || this.d.paused?.(id)) return false;
    if (count) {
      const h = crashHistory(rec.restarts, this.now(), this.d.settings);
      if (h.loop) {
        this.d.log(`manager ${id}: autopilot resume skipped, the crash-loop limit is reached`);
        return false;
      }
      reg.recordExit(id, { exit: rec.exit, restarts: h.restarts });
    }
    this.d.log(`manager ${id}: autopilot ${why}`);
    try {
      await (rec.note ? reg.sendNote(id, crypto.randomUUID()) : reg.resume(id));
      return true;
    } catch (err) {
      this.d.log(`manager ${id}: autopilot resume failed: ${msg(err)}`);
      return false;
    } finally {
      this.pushCurrent(id);
    }
  }

  private cancel(id: string): void {
    if (this.clear(id)) this.pushCurrent(id);
  }

  private clear(id: string): boolean {
    if (!this.pending.has(id)) return false;
    this.timers.clear(this.pending.get(id));
    this.pending.delete(id);
    return true;
  }

  private pushCurrent(id: string): void {
    const rec = this.d.registry.list().find((m) => m.id === id);
    if (rec) this.d.pushHealth(rec);
  }
}
