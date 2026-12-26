import type { Database } from "bun:sqlite";
import { autopilotOn, driveOn, recordAutopilot } from "../policy/autopilot.record.ts";
import { DRIVE_GAP_MIN, driveDecision, driveWakeText, emptyDriveState, nextGapMs, OWNER_ASSIGNEE, stoppedExit, taskSig, type DriveInput, type DriveState, type DriveTask } from "./drive.rules.ts";
import type { ManagerRecord } from "./host.types.ts";
import { projectRootOf } from "./pins.ts";
import { OWNER_REQUEST } from "../board/requests.host.ts";
import { heldSql } from "../tasks/tasks.decide.ts";
import { OPEN_STATUSES } from "../tasks/tasks.types.ts";
import type { WakeDeps } from "./autopilot.wake.ts";
import type { WaitingOn } from "./waiting.on.ts";

// Drive: a manager that stops with open tasks and nothing running gets an app turn that tells it to go on, so the
// owner is not the only thing that wakes it. The decision is drive.rules.ts; this class reads the host and applies it.

/** How often the host runs `DriveWake.tick`. */
export const DRIVE_TICK_MS = 60_000;
const DRIVABLE_LIMIT = 20;
const MIN_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Row { id: number; ext_id: string | null; title: string; status: string; priority: number; updated_at: number; assignee_name: string | null }

const taskOf = (r: Row): DriveTask => ({ id: r.id, extId: r.ext_id, title: r.title, status: r.status, priority: r.priority, updatedAt: r.updated_at, assignee: r.assignee_name });

/**
 * The manager's tasks Drive may push, most urgent first: todo or in progress, then the owner's finished requests it has not closed
 * (`tasks_manager` index). Left out: parked on the owner, or an open question to him about the task or its request.
 */
export function drivableTasks(db: Database, managerId: string): DriveTask[] {
  const select = (where: string) => db.query<Row, [string, string]>(
    `SELECT id, ext_id, title, status, priority, updated_at, assignee_name FROM tasks
     WHERE manager_id = ? AND COALESCE(assignee_name, '') <> ? AND ${where}
     ORDER BY priority ASC, updated_at DESC LIMIT ${DRIVABLE_LIMIT}`,
  ).all(managerId, OWNER_ASSIGNEE).map(taskOf);
  const asked = (ids: string) => `EXISTS (SELECT 1 FROM owner_questions q WHERE q.state = 'open' AND q.task_id IN (${ids}))`;
  const open = select(`status IN ('todo','in_progress') AND NOT ${asked("tasks.id, tasks.parent_id")}
     AND NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = tasks.parent_id AND (p.status = 'cancelled' OR ${heldSql("p")}))`);
  const family = "SELECT c.id FROM tasks c WHERE c.id = tasks.id OR c.parent_id = tasks.id";
  // A step in review is the manager's to check too, unless it is parked on the owner.
  const busy = OPEN_STATUSES.filter((x) => x !== "review").map((x) => `'${x}'`).join(",");
  const finished = select(`status = 'review' AND ${OWNER_REQUEST} AND NOT ${heldSql("tasks")} AND NOT ${asked(family)}
     AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = tasks.id AND (c.status IN (${busy}) OR (c.status = 'review' AND c.assignee_name = '${OWNER_ASSIGNEE}')))
     AND NOT EXISTS (SELECT 1 FROM task_runs r WHERE r.ended_at IS NULL AND r.task_id IN (${family}))`);
  const inReview = db.query<{ id: number }, [number]>("SELECT id FROM tasks WHERE parent_id = ? AND status = 'review' ORDER BY id");
  return [...open, ...finished.map((t): DriveTask => {
    const steps = inReview.all(t.id).map((x) => x.id);
    return { ...t, finished: true, ...(steps.length ? { steps } : {}) };
  })];
}

export interface DriveDeps extends WakeDeps {
  db: Database | null;
  /** test-only override of the `drive` config key. */
  driveOn?: () => boolean;
}

export class DriveWake {
  private readonly now: () => number;
  private readonly record: typeof recordAutopilot;
  private readonly states = new Map<string, DriveState>();
  /** When each manager's next nudge is due, kept from the last tick so `waitingOn` reads no database. */
  private readonly due = new Map<string, number>();
  private busy = false;
  private disposed = false;

  constructor(private readonly d: DriveDeps) {
    this.now = d.now ?? Date.now;
    this.record = d.record ?? recordAutopilot;
  }

  dispose(): void {
    this.disposed = true;
    this.due.clear();
  }

  /** The dashboard's "waiting for Drive's next nudge" line, or null when none is scheduled. */
  waitingOn(id: string): WaitingOn | null {
    const at = this.due.get(id);
    return at !== undefined && at > this.now() ? { kind: "timer", due: new Date(at).toISOString(), label: "Drive's next nudge" } : null;
  }

  /** One pass over the managers: wakes each one the rules allow. A failing manager is logged and never stops the rest. */
  async tick(): Promise<void> {
    const { db } = this.d;
    if (this.disposed || this.busy || !db) return;
    this.busy = true;
    try {
      const enabled = (this.d.autopilot ?? autopilotOn)() && (this.d.driveOn ?? driveOn)();
      for (const m of this.d.registry.list()) {
        try {
          await this.one(m, db, enabled);
        } catch (err) {
          this.d.log(`manager ${m.id}: drive check failed: ${msg(err)}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  private async one(m: ManagerRecord, db: Database, enabled: boolean): Promise<void> {
    // Central (T-854) only thinks with the owner and routes: Drive never wakes it, so it costs nothing while he is away.
    if (!enabled || m.central || m.mode !== "chat" || m.unattended || (m.status !== "waiting" && m.status !== "suspended")) return void this.due.delete(m.id);
    const now = this.now();
    const s = this.states.get(m.id) ?? emptyDriveState();
    const input: DriveInput = {
      mode: m.mode, unattended: !!m.unattended, status: m.status, exitReason: m.exit?.reason ?? null, ownerCut: !!m.ownerStopHeld || !!m.hostStopHeld || stoppedExit(m),
      lastEventAt: m.lastEventAt ? Date.parse(m.lastEventAt) : null, waiting: this.d.registry.waitingOn(m.id) !== null, lastTurnOk: m.lastTurnOk,
      restarts: m.restarts.length, paused: this.d.paused?.(m.id) ?? false, enabled, tasks: drivableTasks(db, m.id),
    };
    const dec = driveDecision(input, s, now);
    if (!dec.wake) return void (dec.nextAt ? this.due.set(m.id, dec.nextAt) : this.due.delete(m.id));
    const day = new Date(now).toISOString().slice(0, 10);
    const count = (s.day === day ? s.count : 0) + 1;
    const next: DriveState = { day, count, noProgress: dec.noProgress, sigAtWake: taskSig(dec.tasks), nextAt: now + nextGapMs(dec.noProgress) };
    this.d.log(`manager ${m.id}: drive woke it (${dec.tasks.length} open)`);
    try {
      await this.d.registry.send(m.id, driveWakeText(dec.tasks, !!m.afterMessage), crypto.randomUUID(), "app");
    } catch (err) {
      // A failed send still uses a slot of the day and waits the base gap again, so a broken manager is retried slowly, not every minute.
      this.states.set(m.id, { ...s, day, count, nextAt: now + DRIVE_GAP_MIN * MIN_MS });
      this.due.set(m.id, now + DRIVE_GAP_MIN * MIN_MS);
      return void this.d.log(`manager ${m.id}: drive wake failed: ${msg(err)}`);
    }
    this.states.set(m.id, next);
    this.due.set(m.id, next.nextAt);
    await this.record("driven", projectRootOf(m.cwd), `woke manager ${m.id} with ${dec.tasks.length} open task${dec.tasks.length === 1 ? "" : "s"}`);
  }
}
