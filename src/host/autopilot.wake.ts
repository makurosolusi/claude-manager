import { autopilotOn, recordAutopilot } from "../policy/autopilot.record.ts";
import type { Reminder } from "../reminders/reminder.types.ts";
import { HOST_RESTART_NOTE } from "./crash.recovery.ts";
import type { CrashResumer, ResumeTimers } from "./crash.resume.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry, UnansweredTurn } from "./manager.registry.ts";
import { projectRootOf } from "./pins.ts";

// Autopilot recovery inside the host: managers come back by themselves instead of waiting for the owner's Resume.
// Boot wake (host restart), crash-loop / startup-failed cool-down, and a wake turn when a project reminder is due.

/** How long after boot the managers the restart interrupted are resumed. */
export const BOOT_WAKE_MS = 30_000;
/** A manager down in a crash loop or after a failed startup is retried once this long after its exit... */
export const COOLDOWN_MS = 60 * 60_000;
/** ...at most this many times per manager per day. */
export const COOLDOWN_MAX_PER_DAY = 3;
const COOLDOWN_REASONS = new Set(["crash-loop", "startup-failed"]);

export interface WakeDeps {
  registry: ManagerRegistry;
  resumer: Pick<CrashResumer, "wake">;
  log: (line: string) => void;
  /** True while the budget pauses this manager: never woken then. */
  paused?: (managerId: string) => boolean;
  /** test-only overrides. */
  autopilot?: () => boolean;
  record?: typeof recordAutopilot;
  now?: () => number;
  timers?: ResumeTimers;
}

const REAL_TIMERS: ResumeTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The app turn a project reminder wakes its manager with; marked as the app's by delivery, never an owner order. */
export const reminderWakeText = (r: Reminder) => `[claude-manager] Reminder ${r.id} is due: ${r.text}`;

export class AutopilotWake {
  private readonly timers: ResumeTimers;
  private readonly now: () => number;
  private readonly on: () => boolean;
  private readonly record: typeof recordAutopilot;
  private readonly cooldowns = new Map<string, unknown>();
  // ponytail: in memory, so the per-day count resets on a host restart; persist it if restarts start dodging the cap.
  private readonly retries = new Map<string, { day: string; n: number }>();
  private readonly fresh = new Map<string, { day: string; n: number }>();
  private boot: unknown;
  private disposed = false;

  constructor(private readonly d: WakeDeps) {
    this.timers = d.timers ?? REAL_TIMERS;
    this.now = d.now ?? Date.now;
    this.on = d.autopilot ?? autopilotOn;
    this.record = d.record ?? recordAutopilot;
    // After the resumer's own exit hook (registered first), so the record already carries the classified reason.
    d.registry.onChildExit((m, _exit, info) => {
      this.scheduleCooldown(d.registry.list().find((x) => x.id === m.id) ?? m);
      void this.freshStart(m.id, info.first).catch((err: unknown) => d.log(`manager ${m.id}: autopilot fresh start failed: ${msg(err)}`));
    });
    d.registry.onResumeCancel((id) => this.clearCooldown(id));
  }

  /** Arms the boot wake and the cool-downs of managers that were already down when the host started. */
  start(): void {
    this.boot = this.timers.set(() => void this.bootWake(), BOOT_WAKE_MS);
    for (const m of this.d.registry.list()) this.scheduleCooldown(m);
  }

  dispose(): void {
    this.disposed = true;
    if (this.boot !== undefined) this.timers.clear(this.boot);
    for (const h of this.cooldowns.values()) this.timers.clear(h);
    this.cooldowns.clear();
  }

  /** Resumes the pinned chat managers the host restart interrupted; each resume counts toward the crash-loop limit. */
  async bootWake(): Promise<void> {
    if (this.disposed || !this.on()) return;
    const due = this.d.registry.list().filter((m) => m.exit?.reason === "host-restart" && m.status === "suspended" && m.note?.includes(HOST_RESTART_NOTE));
    for (const m of due) {
      if (await this.d.resumer.wake(m.id, "resumed a manager the host restart interrupted", true)) {
        await this.record("recovered", projectRootOf(m.cwd), `resumed manager ${m.id} after a host restart`);
      }
    }
    // Managers that were left on a missing transcript (no turn to hand over: the dead child's turn went with the old host).
    for (const m of this.d.registry.list()) if (m.pinned) await this.freshStart(m.id);
  }

  /**
   * A chat manager whose resume found no conversation (`missing-transcript`) starts a new session with the project
   * brain and gets the turn the dead child never answered, so the owner has nothing to do. Autopilot only; at most
   * COOLDOWN_MAX_PER_DAY a day per manager, so a child that keeps dying on it can't loop.
   */
  private async freshStart(id: string, first?: UnansweredTurn): Promise<void> {
    const m = this.d.registry.list().find((x) => x.id === id);
    if (this.disposed || !m || m.exit?.reason !== "missing-transcript" || m.mode === "terminal" || m.pid !== null || this.d.paused?.(id) || !this.on()) return;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const used = this.fresh.get(id);
    const n = used?.day === day ? used.n : 0;
    if (n >= COOLDOWN_MAX_PER_DAY) return this.d.log(`manager ${id}: autopilot fresh starts used up today (${n}/${COOLDOWN_MAX_PER_DAY})`);
    // The slot is held while it runs (two exits at once can't both pass the cap) and given back unless it started.
    this.fresh.set(id, { day, n: n + 1 });
    const giveBack = () => this.fresh.set(id, { day, n });
    try {
      if (!(await this.d.registry.startFresh(id, first))) {
        giveBack();
        if (first) {
          const took = this.d.registry.list().find((x) => x.id === id)?.pid != null;
          this.d.log(`manager ${id}: autopilot fresh start refused; its pending message was not redelivered${took ? " (a child is already running, probably started by the owner's own send)" : " (Claude Code has a transcript for it, or it is a terminal)"}`);
        }
        return;
      }
    } catch (err) {
      giveBack();
      return this.d.log(`manager ${id}: autopilot fresh start failed${first ? ", its pending message was not redelivered" : ""}: ${msg(err)}`);
    }
    this.d.log(`manager ${id}: autopilot restarted it on the project brain, Claude Code had no conversation for it`);
    await this.record("recovered", projectRootOf(m.cwd), `restarted manager ${id} on the project brain: Claude Code had no conversation for it${first ? "; its pending message was delivered" : ""}`);
  }

  /** Wakes the suspended pinned chat manager of each due project reminder with an app turn; global ones wake nobody. */
  async reminders(fired: Reminder[]): Promise<void> {
    if (this.disposed || !fired.some((r) => r.scope === "project") || !this.on()) return;
    for (const r of fired) {
      if (r.scope !== "project" || !r.project) continue;
      const m = this.d.registry.list().find((x) => x.pinned && x.mode === "chat" && x.status === "suspended" && x.pid === null && projectRootOf(x.cwd) === r.project);
      if (!m || this.d.paused?.(m.id)) continue;
      this.d.log(`manager ${m.id}: autopilot woke it for reminder ${r.id}`);
      try {
        await this.d.registry.send(m.id, reminderWakeText(r), crypto.randomUUID(), "app");
      } catch (err) {
        this.d.log(`manager ${m.id}: reminder ${r.id} wake failed: ${msg(err)}`);
        continue;
      }
      await this.record("recovered", r.project, `woke manager ${m.id} for due reminder ${r.id}`);
    }
  }

  private scheduleCooldown(m: ManagerRecord): void {
    const exit = m.exit;
    if (this.disposed || !exit || !COOLDOWN_REASONS.has(exit.reason)) return;
    this.clearCooldown(m.id);
    const delay = Math.max(0, Date.parse(exit.at) + COOLDOWN_MS - this.now());
    this.cooldowns.set(m.id, this.timers.set(() => void this.cooldown(m.id, exit.at), delay));
  }

  private clearCooldown(id: string): void {
    const h = this.cooldowns.get(id);
    if (h === undefined) return;
    this.timers.clear(h);
    this.cooldowns.delete(id);
  }

  /** One retry, only when nothing happened since that exit and today's retries are not used up. */
  private async cooldown(id: string, exitAt: string): Promise<void> {
    this.cooldowns.delete(id);
    const m = this.d.registry.list().find((x) => x.id === id);
    if (this.disposed || !m || m.exit?.at !== exitAt || !COOLDOWN_REASONS.has(m.exit.reason) || !this.on()) return;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const used = this.retries.get(id);
    const n = used?.day === day ? used.n : 0;
    if (n >= COOLDOWN_MAX_PER_DAY) return this.d.log(`manager ${id}: autopilot cool-down retries used up today (${n}/${COOLDOWN_MAX_PER_DAY})`);
    const reason = m.exit.reason;
    if (!(await this.d.resumer.wake(id, `retried after the ${reason} cool-down (${n + 1}/${COOLDOWN_MAX_PER_DAY} today)`, false))) return;
    this.retries.set(id, { day, n: n + 1 });
    await this.record("recovered", projectRootOf(m.cwd), `retried manager ${id} one hour after ${reason} (${n + 1}/${COOLDOWN_MAX_PER_DAY} today)`);
  }
}
