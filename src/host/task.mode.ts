import type { Database } from "bun:sqlite";
import type { PermissionMode } from "../policy/policy.types.ts";
import { getTask } from "../tasks/tasks.store.ts";
import type { ManagerRecord } from "./host.types.ts";

// "Don't ask" for one task (S2): the chat keeps its own mode on its record, and this note beside it lends the loose one. Without the
// note, or with one that is not confirmed, over or too old, the chat's own mode applies: whatever gets lost, the strict mode is left.

/** Why the loan ended. `unclear`: it could not be told whether it still held. `refused`: Claude Code did not take the mode. */
export type ModeBackWhy = "done" | "cancelled" | "check" | "other-task" | "question" | "stopped" | "quiet" | "time" | "picked" | "refused" | "unclear";

/** What the loan is for: his message with inbox number `row` when it was already being worked on, else the first one after it. */
export interface ModeAnchor { row: number; running: boolean; /** The request the chat was on when it was idle; it counts until he sends another. */ task: number | null }

export interface ModeTask extends ModeAnchor {
  /** When it was given (ms). */
  at: number;
  /** When the chat last worked for him (ms). */
  active: number;
  /** The mode a running chat goes back to. */
  back: PermissionMode;
  /** Claude Code took the mode; without it a restart ends the loan. */
  on?: true;
  /** It is over; kept until the chat is known to be back in its own mode. */
  ended?: ModeBackWhy;
}
/** The last loan that ended, for the one line the chat shows. */
export interface ModeBack { at: number; why: ModeBackWhy; to: PermissionMode }

export const MODE_TASK_QUIET_MS = 30 * 60_000;
export const MODE_TASK_MAX_MS = 8 * 3_600_000;
/** How long a new message of his may wait to be filed: until then it may still belong to the request. */
export const MODE_TASK_GRACE_MS = 3 * 60_000;
/** How deep a step may sit under its request. */
const DEPTH_MAX = 20;

/** The time limits alone; a clock that went back is not trusted either. */
export function timeUp(m: Pick<ModeTask, "at" | "active">, now: number): ModeBackWhy | null {
  if (!Number.isFinite(m.at) || !Number.isFinite(m.active) || now < m.at || now < m.active) return "unclear";
  return now - m.at >= MODE_TASK_MAX_MS ? "time" : now - m.active >= MODE_TASK_QUIET_MS ? "quiet" : null;
}

/** The loan holds right now: a new child may start in the loose mode. */
export const lent = (rec: Pick<ManagerRecord, "modeTask">, now: number): boolean => rec.modeTask?.on === true && !rec.modeTask.ended && timeUp(rec.modeTask, now) === null;

/** What the next child of `rec` is started with; undefined = its preset. */
export const spawnMode = (rec: Pick<ManagerRecord, "modeTask" | "permissionMode">, now: number): PermissionMode | undefined => (lent(rec, now) ? "bypassPermissions" : rec.permissionMode);

interface Row { id: number; state: string; taskId: number | null }

/** The request a task belongs to; null when it is gone. */
function requestOf(db: Database, id: number) {
  let t = getTask(db, id);
  for (let i = 0; t?.parentId && i < DEPTH_MAX; i++) t = getTask(db, t.parentId);
  return t;
}

/** How a request ended, or null while it goes on. */
function over(db: Database, id: number): ModeBackWhy | null {
  const t = getTask(db, id);
  if (!t) return "unclear";
  return t.status === "done" ? "done" : t.status === "cancelled" ? "cancelled" : t.status === "review" ? "check" : null;
}

/** What a loan given to chat `id` now is for. `working`: a turn of his runs. */
export function anchorFor(db: Database, id: string, working: boolean): ModeAnchor {
  const last = db.query<Row, [string]>("SELECT id, state, task_id AS taskId FROM task_inbox WHERE manager_id = ? ORDER BY id DESC LIMIT 1").get(id);
  if (!last) return { row: 0, running: false, task: null };
  const task = last.taskId === null ? null : (requestOf(db, last.taskId)?.id ?? null);
  const open = last.state === "open" || (task !== null && over(db, task) === null);
  return { row: last.id, running: working && open, task: open ? task : null };
}

/** Why the request the loan was given for is over; null while it goes on. `working`: a turn runs, so a question of his is still being answered. */
export function requestOver(db: Database, id: string, m: ModeAnchor, working: boolean, now: number): ModeBackWhy | null {
  const rows = db.query<Row & { at: number }, [string, number]>("SELECT id, state, task_id AS taskId, at FROM task_inbox WHERE manager_id = ? AND id >= ? ORDER BY id").all(id, m.row);
  const first = m.running ? rows.find((r) => r.id === m.row) : rows.find((r) => r.id > m.row);
  if (m.running && !first) return "unclear";
  const later = first ? rows.filter((r) => r.id > first.id) : [];
  // Not filed, so nobody can tell whether it is the same request: it is taken for another one.
  if (later.some((r) => r.state === "open" && (now - r.at >= MODE_TASK_GRACE_MS || now < r.at))) return "other-task";
  if (first && first.state !== "open" && first.taskId === null) return working ? null : "question"; // his message was no task
  const own = first?.taskId == null ? m.task : (requestOf(db, first.taskId)?.id ?? -1);
  // Another request of his in the same chat: the loan was not given for that one.
  if (own !== null && later.some((r) => r.taskId !== null && requestOf(db, r.taskId)?.id !== own)) return "other-task";
  return own === null ? null : over(db, own);
}
