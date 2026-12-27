import type { Database } from "bun:sqlite";
import { OWNER_ASSIGNEE } from "../host/drive.rules.ts";
import { getTask, runsOf, updateFields } from "./tasks.store.ts";
import type { RunEvidence, TaskRun } from "./tasks.types.ts";

// A task parked on the owner (assigned to "owner") waits for him only until he acts on it: then it is the team's again. His Undo of
// that act parks it on him as before.

/** History `ref` of a row that handed a task to the team; what follows names the act of his that did it. */
const HANDED = "handed:";

/** The task is no longer parked on him, because he did `act` about it. False when it was not. */
export function handToTeam(db: Database, id: number, act: string, by: string, at: number): boolean {
  if (getTask(db, id)?.assigneeName !== OWNER_ASSIGNEE) return false;
  return updateFields(db, id, { assigneeName: null }, by, at, "the owner acted on it", HANDED + act) > 0;
}

/** A run changed something; one that only read or judged did not. */
export const delivered = (e: RunEvidence | null): boolean => !!e && (e.files.length > 0 || e.commits.length > 0);

/**
 * Parks the task on him again when the helper that took it off him changed nothing and nobody has it since: his part is still to
 * do. The launch marks that take with the run's key as `ref`.
 */
export function parkAfterIdle(db: Database, run: TaskRun, at: number): boolean {
  if (runsOf(db, run.taskId).some((r) => r.managerId === run.managerId && r.runKey === run.runKey && delivered(r.evidence))) return false;
  const last = db.query<{ ref: string | null }, [number]>("SELECT ref FROM task_history WHERE task_id = ? AND field = 'assigneeName' ORDER BY id DESC LIMIT 1").get(run.taskId);
  if (last?.ref !== run.runKey) return false;
  return updateFields(db, run.taskId, { assigneeName: OWNER_ASSIGNEE }, "host", at, "the helper changed nothing") > 0;
}

/** Parks the task on him again if `act` is what took it off him and nobody has it since. */
export function parkAgain(db: Database, id: number, act: string, by: string, at: number): boolean {
  const last = db.query<{ ref: string | null }, [number]>("SELECT ref FROM task_history WHERE task_id = ? AND field = 'assigneeName' ORDER BY id DESC LIMIT 1").get(id);
  if (last?.ref !== HANDED + act || getTask(db, id)?.assigneeName !== null) return false;
  return updateFields(db, id, { assigneeName: OWNER_ASSIGNEE }, by, at, "the owner took it back") > 0;
}
