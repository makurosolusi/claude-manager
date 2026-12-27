import type { Database } from "bun:sqlite";
import { autopilotOn, driveOn, recordAutopilot } from "../policy/autopilot.record.ts";
import {
  dayOf, DRIVE_GAP_MIN, DRIVE_MAX_NO_PROGRESS, DRIVE_STALE_DAYS, DRIVE_TEXT_STALE, driveDecision, driveWakeText, emptyDriveState, heldBack, nextGapMs, stoppedExit, taskSig,
  type DriveInput, type DriveState, type DriveTask,
} from "./drive.rules.ts";
import type { ManagerRecord } from "./host.types.ts";
import { projectRootOf } from "./pins.ts";
import { hangingOf, type HangRow } from "../tasks/tasks.hanging.ts";
import { heldSql } from "../tasks/tasks.held.ts";
import { lastSaid } from "../tasks/tasks.proof.ts";
import { isMaterial, OPEN_STATUSES, type Task } from "../tasks/tasks.types.ts";
import type { WakeDeps } from "./autopilot.wake.ts";
import type { WaitingOn } from "./waiting.on.ts";

// Drive: a manager that stops with open tasks and nothing running gets an app turn that tells it to go on, so the
// owner is not the only thing that wakes it. The decision is drive.rules.ts; this class reads the host and applies it.

/** How often the host runs `DriveWake.tick`. */
export const DRIVE_TICK_MS = 60_000;
const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;
const STALE_MS = DRIVE_STALE_DAYS * DAY_MS;
/** Untouched work goes alone, with no wake to ride on, only this long after the last time some of it was named. */
const ALONE_GAP_MS = DAY_MS;
const OPEN_IN = OPEN_STATUSES.map((s) => `'${s}'`).join(",");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Extra { id: number; ext_id: string | null; assignee: string | null; reason: string | null }
interface Child { parent: number; id: number; status: string; assignee: string | null; kind: Task["kind"]; source: Task["source"]; asked: number }

/** Rows of `hangingOf` as Drive's tasks, in their order. */
function tasksFrom(db: Database, managerId: string, rows: readonly HangRow[]): DriveTask[] {
  if (!rows.length) return [];
  const extra = new Map(db.query<Extra, [string]>(
    `SELECT id, ext_id, assignee_name AS assignee, why AS reason FROM tasks WHERE manager_id = ? AND status IN (${OPEN_IN})`,
  ).all(managerId).map((x) => [x.id, x]));
  return rows.map((r) => {
    const x = extra.get(r.id);
    return {
      id: r.id, extId: x?.ext_id ?? null, title: r.title, status: r.status, priority: r.priority, updatedAt: r.updatedAt, assignee: x?.assignee ?? null,
      ...(r.status === "review" ? { finished: true as const } : {}),
      ...(r.status === "blocked" ? { reason: x?.reason ?? null } : {}),
    };
  });
}

/**
 * The manager's tasks Drive may push: the `hangingOf` rows that are its turn. A finished request names its steps in review itself,
 * so they are not listed twice; a request in review with other work still open under it, or a question about a step, is left out.
 */
export function drivableTasks(db: Database, managerId: string, now = Date.now(), rows = hangingOf(db, { managerId, now }).rows): DriveTask[] {
  const mine = rows.filter((r) => r.turn === "manager");
  const children = mine.some((r) => r.kind === "request" && r.status === "review")
    ? db.query<Child, [string]>(
      `SELECT c.parent_id AS parent, c.id, c.status, c.assignee_name AS assignee, c.kind, c.source,
         EXISTS (SELECT 1 FROM owner_questions q WHERE q.state = 'open' AND q.task_id = c.id) AS asked
       FROM tasks c JOIN tasks p ON p.id = c.parent_id WHERE p.manager_id = ? AND p.status = 'review' ORDER BY c.id`,
    ).all(managerId)
    : [];
  const leftOut = new Set<number>();
  const listedUnder = new Set<number>();
  const steps = new Map<number, number[]>();
  for (const r of mine) {
    if (r.kind !== "request" || r.status !== "review") continue;
    const below = children.filter((c) => c.parent === r.id && !isMaterial(c));
    const open = below.filter((c) => (OPEN_STATUSES as readonly string[]).includes(c.status));
    if (below.some((c) => c.asked) || open.some((c) => c.status !== "review" || c.assignee === "owner")) leftOut.add(r.id);
    else {
      steps.set(r.id, open.map((c) => c.id));
      for (const c of open) listedUnder.add(c.id);
    }
  }
  return tasksFrom(db, managerId, mine.filter((r) => !leftOut.has(r.id) && !listedUnder.has(r.id))).map((t) => {
    const below = steps.get(t.id);
    return below?.length ? { ...t, steps: below } : t;
  });
}

/**
 * Rows that lay untouched and were not named since their last change: undecided ones, and the manager's own once Drive stopped.
 * Never one the owner put aside himself (or under such a request): the manager may not decide that.
 */
function staleTasks(db: Database, managerId: string, rows: readonly HangRow[], stopped: boolean, now: number): DriveTask[] {
  const idle = rows.filter((r) => (r.turn === "undecided" || (stopped && r.turn === "manager")) && now - r.updatedAt >= STALE_MS);
  if (!idle.length) return [];
  const his = new Set(db.query<{ id: number }, []>(
    `SELECT h.task_id AS id FROM task_holds h JOIN tasks t ON t.id = h.task_id WHERE h.by LIKE 'owner:%' AND ${heldSql("t")}`,
  ).all().map((h) => h.id));
  const old = idle.filter((r) => !his.has(r.id) && (r.parentId === null || !his.has(r.parentId)));
  const said = new Map(db.query<{ id: number; at: number }, [string]>(
    "SELECT r.task_id AS id, r.at FROM task_reminded r JOIN tasks t ON t.id = r.task_id WHERE t.manager_id = ?",
  ).all(managerId).map((x) => [x.id, x.at]));
  return tasksFrom(db, managerId, old.filter((r) => (said.get(r.id) ?? -1) < r.updatedAt));
}

/** When untouched work of this manager was last named; 0 = never. */
const lastNamed = (db: Database, managerId: string): number =>
  db.query<{ at: number | null }, [string]>("SELECT MAX(r.at) AS at FROM task_reminded r JOIN tasks t ON t.id = r.task_id WHERE t.manager_id = ?").get(managerId)?.at ?? 0;

function loadState(db: Database, managerId: string): DriveState {
  return db.query<DriveState, [string]>(
    "SELECT day, count, no_progress AS noProgress, sig AS sigAtWake, next_at AS nextAt, woke_at AS wokeAt FROM drive_state WHERE manager_id = ?",
  ).get(managerId) ?? emptyDriveState();
}

function saveState(db: Database, managerId: string, s: DriveState): void {
  db.run("INSERT OR REPLACE INTO drive_state (manager_id, day, count, no_progress, sig, next_at, woke_at) VALUES (?,?,?,?,?,?,?)",
    [managerId, s.day, s.count, s.noProgress, s.sigAtWake, s.nextAt, s.wokeAt]);
}

export interface DriveDeps extends WakeDeps {
  db: Database | null;
  /** test-only override of the `drive` config key. */
  driveOn?: () => boolean;
}

export class DriveWake {
  private readonly now: () => number;
  private readonly record: typeof recordAutopilot;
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
    let s = loadState(db, m.id);
    const rows = hangingOf(db, { managerId: m.id, now }).rows;
    const input: DriveInput = {
      mode: m.mode, unattended: !!m.unattended, status: m.status, exitReason: m.exit?.reason ?? null, ownerCut: !!m.ownerStopHeld || !!m.hostStopHeld || stoppedExit(m),
      lastEventAt: m.lastEventAt ? Date.parse(m.lastEventAt) : null, waiting: this.d.registry.waitingOn(m.id) !== null, lastTurnOk: m.lastTurnOk,
      restarts: m.restarts.length, paused: this.d.paused?.(m.id) ?? false, enabled, tasks: drivableTasks(db, m.id, now, rows), saidAt: lastSaid(db, m.id),
    };
    const dec = driveDecision(input, s, now);
    const stopped = !dec.wake && dec.why === "no-progress";
    if (stopped && s.noProgress < DRIVE_MAX_NO_PROGRESS) {
      s = { ...s, noProgress: DRIVE_MAX_NO_PROGRESS };
      saveState(db, m.id, s);
    }
    // Untouched work rides on a wake, or goes alone, at most once a day, when there is none to send.
    const mayCarry = dec.wake || stopped || dec.why === "no-open-tasks";
    const stale = mayCarry ? staleTasks(db, m.id, rows, stopped, now) : [];
    const held = !dec.wake && stale.length ? (heldBack(s, now) ?? (now - lastNamed(db, m.id) < ALONE_GAP_MS ? "named-today" : null)) : null;
    if (!dec.wake && (!stale.length || held)) {
      const at = held === "gap" ? s.nextAt : dec.nextAt;
      return void (at ? this.due.set(m.id, at) : this.due.delete(m.id));
    }
    const tasks = dec.wake ? dec.tasks : [];
    const day = dayOf(now);
    const count = (s.day === day ? s.count : 0) + 1;
    // A bundle that goes alone leaves the progress check as it was.
    const next: DriveState = dec.wake
      ? { day, count, noProgress: dec.noProgress, sigAtWake: taskSig(tasks), nextAt: now + nextGapMs(dec.noProgress), wokeAt: now }
      : { ...s, day, count, nextAt: now + DRIVE_GAP_MIN * MIN_MS };
    // The state is saved before the send, so a host that stops in between does not wake it twice; the untouched rows count as
    // named only after it, so that host names them at its next wake. Those the text only counts stay due for a later one.
    saveState(db, m.id, next);
    const untouched = stale.length ? `, ${stale.length} untouched` : "";
    this.d.log(`manager ${m.id}: drive woke it (${tasks.length} open${untouched})`);
    try {
      await this.d.registry.send(m.id, driveWakeText(tasks, !!m.afterMessage, stale), crypto.randomUUID(), "app");
    } catch (err) {
      // A failed send still uses a slot of the day and waits the base gap again, so a broken manager is retried slowly, not every minute.
      const nextAt = now + DRIVE_GAP_MIN * MIN_MS;
      saveState(db, m.id, { ...s, day, count, nextAt });
      this.due.set(m.id, nextAt);
      return void this.d.log(`manager ${m.id}: drive wake failed: ${msg(err)}`);
    }
    this.due.set(m.id, next.nextAt);
    db.transaction(() => {
      for (const t of stale.slice(0, DRIVE_TEXT_STALE)) db.run("INSERT OR REPLACE INTO task_reminded (task_id, at) VALUES (?, ?)", [t.id, now]);
    })();
    const what = tasks.length ? `${tasks.length} open task${tasks.length === 1 ? "" : "s"}` : `${stale.length} untouched task${stale.length === 1 ? "" : "s"}`;
    await this.record("driven", projectRootOf(m.cwd), `woke manager ${m.id} with ${what}`);
  }
}
