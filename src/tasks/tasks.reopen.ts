import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { waitsOnAnswer } from "./questions.store.ts";
import { changeInMain, lastSaid, projectFiles, treeOf } from "./tasks.proof.ts";
import { addHistory, applyStep, getTask, lastMove, openStepsOf, runsOf } from "./tasks.store.ts";
import type { SyncCtx } from "./tasks.sync.ts";
import type { Task, TaskRun } from "./tasks.types.ts";

// A done task that a late follow-up (a resume of an ended run) opened again closes again, as it was, when the follow-up
// changed nothing that is not in the main branch and the owner neither said nor moved anything meanwhile.

const OWNER_ASSIGNEE = "owner";
const CLOSED_AGAIN_WHY = "closed again: a late follow-up changed nothing that is not in the main branch";

/** What the task was before the follow-up opened it; `row` is the history row of that opening. */
interface Reopened { row: number; old: string; ref: string | null; result: string | null; doneAt: number | null; unverified: number; at: number }

const forget = (db: Database, taskId: number) => db.run("DELETE FROM task_reopened WHERE task_id = ?", [taskId]);

/** Runs `open`, the move a resume makes, and remembers what a done task was. Kept in tasks.db: the host may restart meanwhile. */
export async function rememberDone(s: SyncCtx, taskId: number, open: () => Promise<boolean>): Promise<void> {
  const t = getTask(s.db, taskId);
  const close = t?.status === "done" ? lastMove(s.db, taskId) : null;
  if (!(await open()) || t?.status !== "done") return;
  s.db.run("INSERT OR REPLACE INTO task_reopened (task_id, row, old, ref, result, done_at, unverified, at) VALUES (?,?,?,?,?,?,?,?)",
    [taskId, lastMove(s.db, taskId)!.id, close?.new === "done" ? (close.old ?? "review") : "review", close?.new === "done" ? (close.ref ?? null) : null, t.result ?? null, t.doneAt, t.unverified ? 1 : 0, s.now()]);
}

/** He said or moved something, new work was launched, or something now waits: the task is for review again. */
function touched(db: Database, t: Task, r: Reopened): boolean {
  const family = db.query<{ id: number }, [number]>("SELECT id FROM tasks WHERE id = ?1 OR parent_id = ?1").all(t.id).map((x) => x.id);
  const marks = family.map(() => "?").join(",");
  const moved = db.query(`SELECT 1 FROM task_history WHERE id > ? AND task_id IN (${marks})
    AND (by LIKE 'owner:%' OR by LIKE 'telegram:%' OR (kind = 'status' AND by <> 'host') OR kind = 'run')`).get(r.row, ...family);
  // What he said since the close counts, also before the resume.
  return !!moved || (!!t.managerId && lastSaid(db, t.managerId) > (r.doneAt ?? r.at)) || openStepsOf(db, t.id).length > 0 || t.assigneeName === OWNER_ASSIGNEE
    || waitsOnAnswer(db, family, [], r.at);
}

/** The follow-up's run ended well and left no edit that is uncommitted or not in the main branch. No verify record: not known. */
async function leftNothing(s: SyncCtx, t: Task, run: TaskRun, resumed: number): Promise<boolean> {
  const e = run.evidence;
  if (!e || e.status === "PARTIAL" || e.status === "BLOCKED" || e.status === "FAILED" || (run.outcome !== "verified" && run.outcome !== "unverified")) return false;
  let byHash = true;
  for (const sha of e.commits) if (!(byHash = await s.git.merged(t.cwd, sha))) break;
  const files = projectFiles(t.cwd, e.files);
  // A worktree that still stands may hold edits the main checkout knows nothing about.
  for (const [tree, of] of Map.groupBy(files, (f) => treeOf(t.cwd, f))) {
    if (tree && existsSync(tree) && !(await s.git.allInBase(tree, of, t.createdAt))) return false;
  }
  // A squash merge gives the commit another hash: then the change must be seen in the main branch, made since the resume
  // (the work the task was first closed on changed these files too).
  const inMain = await changeInMain(s.git, [{ cwd: t.cwd, files, commits: e.commits, startedAt: byHash ? t.createdAt : resumed }]);
  return byHash ? inMain !== false : inMain === true;
}

/** After a run reported: closes the reopened task again with the result, `doneAt` and `unverified` it had, or leaves it in review. */
export async function closeAgain(s: SyncCtx, taskId: number): Promise<void> {
  const r = s.db.query<Reopened, [number]>("SELECT row, old, ref, result, done_at AS doneAt, unverified, at FROM task_reopened WHERE task_id = ?").get(taskId);
  const t = r && getTask(s.db, taskId);
  if (!r || !t || t.status !== "review") return; // still in progress: another run of it is live
  let nothing = !touched(s.db, t, r);
  for (const run of runsOf(s.db, taskId)) {
    if (nothing && run.endedAt !== null && run.endedAt >= r.at) nothing = await leftNothing(s, t, run, r.at);
  }
  s.db.transaction(() => {
    forget(s.db, taskId);
    // Asked again after git: he may have written while it ran. applyStep refuses a task that moved.
    if (!nothing || touched(s.db, t, r)) return;
    if (!applyStep(s.db, t, { status: "done", why: null, unverified: !!r.unverified, ...(r.result === null ? {} : { result: r.result }), history: [] }, "host", s.now())) return;
    if (r.doneAt !== null) s.db.run("UPDATE tasks SET done_at = ? WHERE id = ?", [r.doneAt, taskId]);
    // The old close's `old` and `ref`, so its Undo still finds it.
    addHistory(s.db, taskId, { kind: "status", field: "status", old: r.old, new: "done", why: CLOSED_AGAIN_WHY, ref: r.ref ?? undefined }, "host", s.now());
  }).immediate();
}
