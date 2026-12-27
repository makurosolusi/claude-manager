import type { Database } from "bun:sqlite";
import { closesWith, closeWith, getTask, lastMove, waitsOnOwner } from "./tasks.store.ts";
import { isMaterial, OPEN_STATUSES } from "./tasks.types.ts";

// Once: the steps left open under tasks that were closed before steps closed with them (docs/plans/nothing-forgotten-t2061.md).

export const HANGING_STEPS_SWEEP = "hanging-steps-v1";

/**
 * Closes, as the host, the steps in review and the documents and notes left under a closed task, so the Undo of that task's last
 * move opens them again. Every other step stays, as nobody finished or decided it; so does one under a task that never moved (there
 * is no move to undo). Returns the closed ids; none when it already ran.
 */
export function sweepSteps(db: Database, now: number): number[] {
  db.run("CREATE TABLE IF NOT EXISTS task_sweeps (name TEXT PRIMARY KEY, at INTEGER NOT NULL)");
  return db.transaction(() => {
    if (!db.run("INSERT OR IGNORE INTO task_sweeps (name, at) VALUES (?, ?)", [HANGING_STEPS_SWEEP, now]).changes) return [];
    const hanging = db.query<{ id: number; parent: number }, string[]>(`SELECT t.id, p.id AS parent FROM tasks t JOIN tasks p ON p.id = t.parent_id
      WHERE t.status IN (${OPEN_STATUSES.map(() => "?").join(",")}) AND p.status IN ('done','cancelled') AND COALESCE(p.result, '') <> 'merged' ORDER BY t.id`);
    const closed: number[] = [];
    // Until a pass closes nothing: a step closed here may have steps of its own.
    for (let found = true; found;) {
      found = false;
      for (const row of hanging.all(...OPEN_STATUSES)) {
        const step = getTask(db, row.id)!;
        const parent = getTask(db, row.parent)!;
        const finished = (step.status === "review" || isMaterial(step)) && !waitsOnOwner(db, step);
        const to = finished && lastMove(db, parent.id) ? closesWith(db, step, parent.status, "host") : null;
        if (to && closeWith(db, step, parent.id, to, "host", now)) {
          closed.push(step.id);
          found = true;
        }
      }
    }
    return closed;
  }).immediate();
}
