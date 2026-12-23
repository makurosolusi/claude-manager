import type { ManagersSettings } from "../config/config.managers.ts";
import type { Exit } from "./chat.process.ts";
import { cutError, cutNote, cutRule, cutTitle, nobodyAt, reportOnNode, reportUnknownTurn } from "./crash.cut.ts";
import { classify, crashHistory, crashNote, HOST_RESTART_NOTE, RESUME_BACKOFF_MS, ringFacts } from "./crash.recovery.ts";
import type { ExitReason, ManagerRecord } from "./host.types.ts";
import type { ExitInfo, ManagerRegistry } from "./manager.registry.ts";
import type { NotifyKind } from "./notify.ts";
import { turnErrorOf } from "./turn.error.classify.ts";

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
  /** Nobody sits at this machine for the manager (an unattended node, or sleep mode): a cut gets one automatic resume. Default `nobodyAt`. */
  unattended?: (rec: ManagerRecord) => boolean;
  /** Files the alert for the node's principal; default `reportOnNode` (false off a node). */
  report?: (title: string, body: string, managerId: string) => boolean;
  now?: () => number;
  timers?: ResumeTimers;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** How long after a cut the one automatic resume on an unattended machine waits. */
export const CUT_RESUME_DELAY_MS = RESUME_BACKOFF_MS[0];
/** How long a chat a host interrupt ended has to carry on (the send-now's own turn) before it counts as stuck. */
export const CUT_SETTLE_MS = 5_000;
/** Our own stops with nothing to report (a connection stop resumes through connection.failover.ts, a restart starts again at once). */
const QUIET_STOPS: readonly ExitReason[] = ["owner", "host-stop", "reaped", "host-restart", "connection", "restart"];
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
  /** Managers that got their one automatic resume after a cut (`onCut`). */
  private readonly cutResumed = new Set<string>();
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
    if (this.disposed || !base || QUIET_STOPS.includes(base.reason)) return;
    // It died while it answered another device's message: no note, no automatic resume, no alert; the message is settled by the peers queue.
    if (info.message) return this.d.pushHealth(reg.recordExit(m.id, { exit: base, status: "suspended" }));
    // A budget stop or a host interrupt keeps its reason (classify would read the clean stop as `owner`).
    if (base.reason === "budget" || base.reason === "cut") return this.onCut(m, base, info);
    const facts = { turnRunning: info.turnOpen, openCalls: info.openCalls, pendingApprovals: info.pendingApprovals, sent: info.sent, ...(base.cut ? { cut: base.cut } : {}) };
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
    if (info.turnOpen && reason.startsWith("crash")) this.noteDiedTurn(m, exit, info, delayMs !== null);
  }

  /**
   * The turn the child died in: `lastError` classified from its exit, stderr tail and the turn's events (`resumes`: the
   * crash resume restarts it). One nothing explains also goes to the principal when nobody sits at this machine.
   */
  private noteDiedTurn(m: ManagerRecord, exit: Exit, info: ExitInfo, resumes: boolean): void {
    const input = { result: null, events: info.ring.snapshot(), exit: { code: exit.code, signal: exit.signal }, stderr: exit.stderrTail, garbled: exit.garbled ?? 0, retried: false, resumes };
    const { error } = turnErrorOf(input, new Date(this.now()).toISOString());
    reportUnknownTurn(m, error, this.d); // `m` is the record before this failure: it says whether this spell already alerted
    this.d.registry.noteTurn(m.id, { ok: false, error });
  }

  /**
   * A manager the budget or a host interrupt suspended. Quiet (no turn, no open call, no interrupt): only its health.
   * Mid-work it is treated like a failed start: lastError, a host note naming the rule, the owner alert and the node
   * report, and on an unattended machine one automatic resume; none again while no turn has ended well since.
   */
  private onCut(m: ManagerRecord, base: NonNullable<ManagerRecord["exit"]>, info: ExitInfo): void {
    // The budget's interrupt may land just after the turn ended well: that turn was not cut.
    const finished = !base.cut || (base.reason === "budget" && m.lastTurnOk === true);
    if (!info.turnOpen && !info.openCalls.length && finished) return this.d.pushHealth(m);
    if (base.reason === "budget") return this.alertCut(m, base);
    // A send-now cut by the SIGINT fallback: the interrupt waits for this exit, so the sender's turn starts a new child at
    // once. Any send, resume or stop cancels this check (`cancelResume` always runs the hooks), and it re-checks the state:
    // only a chat still suspended at the same exit after `CUT_SETTLE_MS` did not continue, and then it alerts.
    this.clear(m.id);
    this.pending.set(m.id, this.timers.set(() => {
      this.pending.delete(m.id);
      const rec = this.d.registry.list().find((r) => r.id === m.id);
      if (this.disposed || !rec) return;
      if (rec.status !== "suspended" || rec.pid !== null || rec.exit?.at !== base.at) return this.d.log(`manager ${m.id}: carried on after the interrupt; no alert`);
      this.alertCut(rec, base);
    }, CUT_SETTLE_MS));
  }

  /** The alert half of `onCut`, for a manager that stays suspended mid-work. */
  private alertCut(m: ManagerRecord, base: NonNullable<ManagerRecord["exit"]>): void {
    const reg = this.d.registry;
    const exit = { ...base, problem: "interrupted" as const };
    const again = this.cutResumed.has(m.id) && m.lastTurnOk !== true;
    const resume = !again && m.pinned && m.mode !== "terminal" && !this.d.paused?.(m.id) && (this.d.unattended ?? ((r) => nobodyAt(r.cwd, this.d.log)))(m);
    const resumeAt = resume ? new Date(this.now() + CUT_RESUME_DELAY_MS).toISOString() : undefined;
    reg.noteTurn(m.id, { ok: false, error: cutError(exit) });
    const rec = reg.recordExit(m.id, { exit, status: "suspended", note: cutNote(exit), resumeAt });
    const title = cutTitle(m, `suspended mid-work by ${cutRule(exit)}`);
    this.d.log(`manager ${m.id}: ${title}${again ? "; not resumed again, the last automatic resume got no turn done" : ""}`);
    this.d.pushHealth(rec);
    this.d.notify("suspended", m.id);
    try {
      (this.d.report ?? reportOnNode)(title, `${exit.at}: ${cutError(exit).message}${resume ? "; resuming once automatically" : ""}`, m.id);
    } catch (err) {
      this.d.log(`manager ${m.id}: reporting the suspend to the principal failed: ${msg(err)}`);
    }
    if (!resume) return;
    this.cutResumed.add(m.id);
    this.schedule(m.id, base.at, CUT_RESUME_DELAY_MS, "it was suspended mid-work");
  }

  private schedule(id: string, exitAt: string, delayMs: number, why = "a crash"): void {
    this.clear(id);
    this.pending.set(id, this.timers.set(() => this.fire(id, exitAt, why), delayMs));
  }

  /** Resumes only when nothing happened since the crash: still pinned, still no child, the same exit. */
  private fire(id: string, exitAt: string, why: string): void {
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
    this.d.log(`manager ${id}: resuming automatically after ${why} (${rec.restarts.length}/${this.d.settings.crashMaxResumes})`);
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
      // Autopilot's wake is only the boot resume after a host restart: counted toward the loop limit, but not a crash.
      reg.recordExit(id, { exit: rec.exit, restarts: h.restarts, hostResume: h.restarts.at(-1) });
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
