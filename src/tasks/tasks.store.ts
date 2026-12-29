import type { Database, SQLQueryBindings } from "bun:sqlite";
import type { StepFrom } from "../board/board.types.ts";
import { projectScopes } from "../board/project.scope.ts";
import { OWNER_REQUEST } from "../board/requests.host.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { OWNER_ASSIGNEE } from "../host/drive.rules.ts";
import type { ChannelOrigin } from "../telegram/telegram.types.ts";
import { numberOf, searchWords, textTest } from "./search.match.ts";
import { heldSql } from "./tasks.held.ts";
import type { HistoryDraft, StepResult } from "./tasks.machine.ts";
import {
  emptyCounts, isMaterial, isOpen, taskRef, TASKS_PAGE_DEFAULT, TASKS_PAGE_MAX, HISTORY_PAGE,
  type ResultCode, type RunEvidence, type Task, type TaskHistory, type TaskListItem, type TaskPage, type TaskRun, type TaskSource, type TaskStatus,
} from "./tasks.types.ts";
import type { TasksListArgs } from "./tasks.verbs.types.ts";

// Reads and writes of tasks.db. The host is the only writer. Every status change is a compare-and-set, and a history row is
// written only when a value changes.

type Row = Record<string, any>; // sqlite rows, mapped by rowTask/rowRun below
const TASK_COLS = `t.id, t.parent_id AS parentId, t.project, t.cwd, t.manager_id AS managerId, t.scope, t.title, t.body, t.status, t.why,
  t.priority, t.source, t.ext_id AS extId, t.assignee_name AS assigneeName, t.assignee_role AS assigneeRole, t.assignee_model AS assigneeModel,
  t.est_min AS estMin, t.est_tokens AS estTokens, t.branch, t.unverified, t.created_at AS createdAt, t.updated_at AS updatedAt,
  t.started_at AS startedAt, t.done_at AS doneAt, t.origin, t.kind, t.doc, t.result`;
const RUN_COLS = `manager_id AS managerId, run_key AS runKey, task_id AS taskId, agent_id AS agentId, name, role, model, wstatus, link, rid,
  outcome, commits, evidence, started_at AS startedAt, ended_at AS endedAt, tokens, resumed_at AS resumedAt, aside`;
const HIST_COLS = "id, task_id AS taskId, at, by, kind, field, old, new, why, ref";

const rowTask = (r: Row): Task => ({ ...r, unverified: r.unverified === 1, origin: r.origin ? JSON.parse(r.origin) : null }) as Task;
const rowRun = (r: Row): TaskRun => ({ ...r, commits: JSON.parse(r.commits), evidence: r.evidence ? JSON.parse(r.evidence) : null, aside: r.aside === 1 }) as TaskRun;

/** Fields a new task needs; the rest default (status todo, priority 2). */
export type NewTask = Pick<Task, "project" | "cwd" | "title" | "source"> & Partial<Pick<Task,
  "parentId" | "managerId" | "scope" | "body" | "status" | "why" | "priority" | "extId" | "assigneeName" | "assigneeRole" | "assigneeModel" | "estMin" | "branch" | "kind" | "doc">>;
/** Fields `updateFields` may change, each with its own history row. */
export type TaskPatch = Partial<Pick<Task, "parentId" | "title" | "body" | "priority" | "extId" | "assigneeName" | "assigneeRole" | "assigneeModel" | "estMin" | "branch">>;
const PATCH_COLS: Record<keyof TaskPatch, string> = {
  parentId: "parent_id", title: "title", body: "body", priority: "priority", extId: "ext_id",
  assigneeName: "assignee_name", assigneeRole: "assignee_role", assigneeModel: "assignee_model", estMin: "est_min", branch: "branch",
};

/** Appends one history row and returns it. */
export function addHistory(db: Database, taskId: number, h: HistoryDraft, by: string, at: number): TaskHistory {
  return db.query<TaskHistory, SQLQueryBindings[]>(`INSERT INTO task_history (task_id, at, by, kind, field, old, new, why, ref) VALUES (?,?,?,?,?,?,?,?,?) RETURNING ${HIST_COLS}`)
    .get(taskId, at, by, h.kind, h.field ?? null, h.old ?? null, h.new ?? null, h.why ?? null, h.ref ?? null)!;
}

export function getTask(db: Database, id: number): Task | null {
  const r = db.query<Row, [number]>(`SELECT ${TASK_COLS} FROM tasks t WHERE t.id = ?`).get(id);
  return r ? rowTask(r) : null;
}

/** The mirrored or brain row with this external id in its scope, or null. */
export function findByExt(db: Database, source: TaskSource, scope: string, extId: string): Task | null {
  const r = db.query<Row, [string, string, string]>(`SELECT ${TASK_COLS} FROM tasks t WHERE t.source = ? AND t.scope = ? AND t.ext_id = ?`).get(source, scope, extId);
  return r ? rowTask(r) : null;
}

/**
 * Inserts a task with a `created` history row. A row with the same (source, scope, extId) is kept as it is: the result is that row
 * with `created: false`.
 */
export function upsertTask(db: Database, t: NewTask, by: string, at: number): { task: Task; created: boolean } {
  return db.transaction(() => {
    const status = t.status ?? "todo";
    // Look first: a conflicting INSERT would still burn an AUTOINCREMENT id and leave a gap in the T-n numbers.
    const had = t.extId == null ? null : findByExt(db, t.source, t.scope ?? t.project, t.extId);
    if (had) return { task: had, created: false };
    const ins = db.query<{ id: number }, SQLQueryBindings[]>(`INSERT INTO tasks (parent_id, project, cwd, manager_id, scope, title, body, status, why, priority,
      source, ext_id, assignee_name, assignee_role, assignee_model, est_min, branch, created_at, updated_at, started_at, kind, doc)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source, scope, ext_id) WHERE ext_id IS NOT NULL DO NOTHING RETURNING id`)
      .get(t.parentId ?? null, t.project, t.cwd, t.managerId ?? null, t.scope ?? t.project, t.title, t.body ?? "", status, t.why ?? null, t.priority ?? 2,
        t.source, t.extId ?? null, t.assigneeName ?? null, t.assigneeRole ?? null, t.assigneeModel ?? null, t.estMin ?? null, t.branch ?? null,
        at, at, status === "in_progress" ? at : null, t.kind ?? null, t.doc ?? null);
    if (!ins) return { task: findByExt(db, t.source, t.scope ?? t.project, t.extId!)!, created: false };
    addHistory(db, ins.id, { kind: "created", new: status, why: t.why ?? null }, by, at);
    return { task: getTask(db, ins.id)!, created: true };
  }).immediate();
}

/** Marks a task as promised in a Telegram chat; a task that already has an origin keeps it. */
export function setOrigin(db: Database, id: number, origin: ChannelOrigin): void {
  db.run("UPDATE tasks SET origin = ? WHERE id = ? AND origin IS NULL", [JSON.stringify(origin), id]);
}

/** Names a request for the owner; a task that already has a label keeps it. */
export function setLabel(db: Database, id: number, label: string): void {
  db.run("UPDATE tasks SET label = ? WHERE id = ? AND label IS NULL", [label, id]);
}

/** Sets the changed fields only, one `field` history row each; returns how many changed. Unknown id: 0. */
export function updateFields(db: Database, id: number, patch: TaskPatch, by: string, at: number, why?: string, ref?: string): number {
  return db.transaction(() => {
    const cur = getTask(db, id);
    if (!cur) return 0;
    const keys = (Object.keys(patch) as (keyof TaskPatch)[]).filter((k) => patch[k] !== undefined && patch[k] !== cur[k]);
    for (const k of keys) {
      db.run(`UPDATE tasks SET ${PATCH_COLS[k]} = ?, updated_at = ? WHERE id = ?`, [patch[k] ?? null, at, id]);
      addHistory(db, id, { kind: "field", field: k, old: cur[k] == null ? null : String(cur[k]), new: patch[k] == null ? null : String(patch[k]), why: why ?? null, ref: ref ?? null }, by, at);
    }
    return keys.length;
  }).immediate();
}

/**
 * Applies a machine step to `task` if its status is still `task.status` (compare-and-set). Writes the step's history rows.
 * started_at is set on the first in_progress; done_at on done (cleared when it leaves done). Every close gets a `result` (the step's
 * text, else a code); leaving done or cancelled clears it. Closing a task closes the steps below it that `closesWith` names (none
 * when it was merged into another), and an `undo` step brings those back. Returns false when the row moved.
 */
export function applyStep(db: Database, task: Task, step: StepResult, by: string, at: number): boolean {
  return db.transaction(() => {
    const last = step.undo ? lastMove(db, task.id) : null;
    const unv = step.unverified === undefined ? (step.status === "done" ? task.unverified : false) : step.unverified;
    const result = isOpen(step.status) ? null : step.result ?? defaultResult(step.status, by);
    const res = db.run(`UPDATE tasks SET result = CASE WHEN status = ? THEN result ELSE ? END, status = ?, why = ?, unverified = ?, updated_at = ?,
        started_at = CASE WHEN ? = 'in_progress' THEN COALESCE(started_at, ?) ELSE started_at END,
        done_at = CASE WHEN ? = 'done' THEN COALESCE(done_at, ?) ELSE NULL END
      WHERE id = ? AND status = ?`, [step.status, result, step.status, step.why, unv ? 1 : 0, at, step.status, at, step.status, at, task.id, task.status]);
    if (res.changes === 0) return false;
    for (const h of step.history) addHistory(db, task.id, h, by, at);
    if (last?.old === step.status && last.new === task.status) openLinked(db, last.id, by, at);
    // A task closed with another takes nothing along: the one that moved already went through every depth.
    if (isOpen(task.status) && !isOpen(step.status) && step.result !== "merged" && step.history.some((h) => h.kind === "status" && !h.ref?.startsWith(WITH))) {
      for (const s of openStepsOf(db, task.id)) {
        const to = closesWith(db, s, step.status, by);
        if (to) closeWith(db, s, task.id, to, by, at);
      }
    }
    return true;
  }).immediate();
}

const byOwner = (by: string): boolean => by.startsWith("owner:") || by.startsWith("telegram:");

/** A helper is still on it; a run that moves no status does not count. */
export const liveRun = (db: Database, id: number): boolean => runsOf(db, id).some((r) => r.endedAt === null && !r.aside);

/** The owner put it off or kept it himself, and that still counts. */
export const putOffByOwner = (db: Database, id: number): boolean =>
  !!db.query(`SELECT 1 FROM task_holds h JOIN tasks t ON t.id = h.task_id WHERE t.id = ? AND h.by LIKE 'owner:%' AND ${heldSql("t")}`).get(id);

/** It is parked on him, or a question to him about it is open. */
export const waitsOnOwner = (db: Database, step: Task): boolean =>
  step.assigneeName === OWNER_ASSIGNEE || !!db.query("SELECT 1 FROM owner_questions WHERE task_id = ? AND state = 'open'").get(step.id);

/** What an open step becomes when the task above it is closed as `to` by `by`; null = it stays open. */
export function closesWith(db: Database, step: Task, to: TaskStatus, by: string): TaskStatus | null {
  if (liveRun(db, step.id) || (!byOwner(by) && putOffByOwner(db, step.id))) return null;
  // What waits on him only he ends, or a manager who drops the whole work.
  if (waitsOnOwner(db, step)) return byOwner(by) || (by.startsWith("manager:") && to === "cancelled") ? to : null;
  if (step.status === "review" || isMaterial(step)) return to;
  if (byOwner(by)) return "cancelled";
  return to === "cancelled" ? to : null;
}

/** History `ref` of a move made because another task moved: the status row that caused it, then what the task was before. Its Undo carries `UNDONE` and the row it takes back. */
export const WITH = "with:";

type Move = { id: number; old: TaskStatus; new: TaskStatus; by: string; ref: string | null };

/** The newest status row of a task. */
export const lastMove = (db: Database, id: number): Move | null =>
  db.query<Move, [number]>("SELECT id, old, new, by, ref FROM task_history WHERE task_id = ? AND kind = 'status' ORDER BY id DESC LIMIT 1").get(id);

/** Closes `t` because task `cause` just moved; the Undo of that move opens it again. False when `t` moved meanwhile. */
export function closeWith(db: Database, t: Task, cause: number, to: TaskStatus, by: string, at: number): boolean {
  const ref = `${WITH}${lastMove(db, cause)!.id}:${JSON.stringify({ why: t.why, unverified: t.unverified })}`;
  return applyStep(db, t, { status: to, why: null, history: [{ kind: "status", field: "status", old: t.status, new: to, why: `closed with ${taskRef(cause)}`, ref }] }, by, at);
}

/** Puts back what closed because of the status row `row` and did not move since. */
function openLinked(db: Database, row: number, by: string, at: number): void {
  for (const { id } of db.query<{ id: number }, [number, string]>("SELECT DISTINCT task_id AS id FROM task_history WHERE id > ? AND kind = 'status' AND ref LIKE ?").all(row, `${WITH}${row}:%`)) {
    const t = getTask(db, id);
    const m = lastMove(db, id);
    const link = `${WITH}${row}:`;
    if (!t || !m?.ref?.startsWith(link) || m.new !== t.status) continue;
    const was = JSON.parse(m.ref.slice(link.length)) as Pick<Task, "why" | "unverified">;
    applyStep(db, t, { status: m.old, ...was, undo: true, history: [{ kind: "status", field: "status", old: t.status, new: m.old, why: was.why, ref: `${WITH}${UNDONE}${m.id}` }] }, by, at);
  }
}

/** The owner request a task belongs to at any depth, or is itself; null when it belongs to none. */
export function requestOf(db: Database, id: number): Task | null {
  const r = db.query<Row, [number]>(`WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT p.parent_id FROM tasks p JOIN up ON p.id = up.id WHERE p.parent_id IS NOT NULL)
    SELECT ${TASK_COLS} FROM tasks t WHERE t.id IN (SELECT id FROM tasks WHERE id IN (SELECT id FROM up) AND ${OWNER_REQUEST})`).get(id);
  return r ? rowTask(r) : null;
}

/** The open steps below a task, at any depth. */
export const openStepsOf = (db: Database, id: number): Task[] => stepsOf(db, id).filter((t) => isOpen(t.status));

/** Every step below a task, at any depth. */
export function stepsOf(db: Database, id: number): Task[] {
  return db.query<Row, [number]>(`WITH RECURSIVE down(id) AS (SELECT id FROM tasks WHERE parent_id = ? UNION SELECT c.id FROM tasks c JOIN down ON c.parent_id = down.id)
    SELECT ${TASK_COLS} FROM tasks t WHERE t.id IN (SELECT id FROM down) ORDER BY t.id`).all(id).map(rowTask);
}

/** The code of a close nobody described: who closed it says what it was. */
function defaultResult(status: TaskStatus, by: string): ResultCode {
  if (status === "done") return byOwner(by) ? "closed_by_you" : "finished";
  return byOwner(by) ? "dropped_by_you" : "dropped";
}

/** A history page of one task, newest first; `next` is the `before` of the following page. */
export function listHistory(db: Database, taskId: number, before?: number, limit = HISTORY_PAGE): { items: TaskHistory[]; next: number | null } {
  const items = db.query<TaskHistory, [number, number, number]>(`SELECT ${HIST_COLS} FROM task_history WHERE task_id = ? AND id < ? ORDER BY id DESC LIMIT ?`)
    .all(taskId, before ?? Number.MAX_SAFE_INTEGER, limit + 1);
  const more = items.length > limit;
  return { items: items.slice(0, limit), next: more ? items[limit - 1]!.id : null };
}

/** In a status row's `ref`, before the id of the status row it takes back: neither of the two counts as a move. */
export const UNDONE = "undo:";

// `+kind` keeps the planner off the index on `kind`, which would read every task's history.
export const MOVED_SQL = `WITH ids AS (SELECT value AS id FROM json_each(?1)),
    moves AS (SELECT id AS row, task_id, at, field, new, ref FROM task_history
      WHERE task_id IN (SELECT id FROM ids) AND (+kind = 'status' OR (+kind = 'field' AND field IN ('decision', 'rethink')))),
    taken AS (SELECT row, CASE
        WHEN field = 'status' AND instr(ref, '${UNDONE}') > 0 THEN CAST(substr(ref, instr(ref, '${UNDONE}') + ${UNDONE.length}) AS INTEGER)
        WHEN field = 'decision' AND new = 'undo' THEN json_extract(ref, '$.row') END AS undone FROM moves),
    gone AS (SELECT row FROM taken WHERE undone IS NOT NULL UNION SELECT undone FROM taken WHERE undone IS NOT NULL)
    SELECT id, MAX(at) AS at FROM (
      SELECT task_id AS id, at FROM moves WHERE row NOT IN (SELECT row FROM gone)
      UNION ALL SELECT task_id AS id, MAX(started_at, COALESCE(ended_at, 0)) AS at FROM task_runs WHERE task_id IN (SELECT id FROM ids)
      UNION ALL SELECT task_id AS id, at FROM task_proofs WHERE task_id IN (SELECT id FROM ids)
    ) GROUP BY id`;

/**
 * When each task last moved: a run started or ended, its status changed, a decision was made, it was thought about again (a note, a skip, a trial
 * or its result), or a proof was shared; a move that was undone does not count. A task that never did is left out. One query over all history, not a page of it, so later field rows cannot hide a status row.
 */
export function movedTimes(db: Database, ids: readonly number[]): Map<number, number> {
  const rows = db.query<{ id: number; at: number }, [string]>(MOVED_SQL).all(JSON.stringify(ids));
  return new Map(rows.map((r) => [r.id, r.at]));
}

export function subtasksOf(db: Database, id: number): Task[] {
  return db.query<Row, [number]>(`SELECT ${TASK_COLS} FROM tasks t WHERE t.parent_id = ? ORDER BY t.id`).all(id).map(rowTask);
}

/** Parses a `"<updatedAt>:<id>"` cursor; null when malformed. */
export function parseCursor(c: string): { at: number; id: number } | null {
  const m = /^(\d+):(\d+)$/.exec(c);
  return m ? { at: Number(m[1]), id: Number(m[2]) } : null;
}

/** The keys of the projects that are not hidden, as one JSON array for `json_each`. */
export function shownProjects(db: Database): string {
  return JSON.stringify(projectScopes(db, { all: true }, loadConfigSync().hiddenProjects ?? []).flatMap((s) => s.keys));
}

/** The texts `q` looks in; a word naming a number also looks at the start of the id (search.match.ts). */
const SEARCHED = ["t.title", "t.label", "t.body"];

/** WHERE clause and binds of the list filters; `withStatus` false leaves out the status filter (for the per-status counts). */
function filters(a: TasksListArgs, withStatus: boolean, shown: string | null): { sql: string; binds: SQLQueryBindings[] } {
  const w: string[] = [];
  const binds: SQLQueryBindings[] = [];
  if (shown !== null) { w.push("t.project IN (SELECT value FROM json_each(?))"); binds.push(shown); }
  if (a.project) { w.push("t.project = ?"); binds.push(a.project); }
  if (a.managerId) { w.push("t.manager_id = ?"); binds.push(a.managerId); }
  if (a.agent) { w.push("(t.assignee_name = ? OR t.assignee_role = ?)"); binds.push(a.agent, a.agent); }
  for (const word of searchWords(a.q)) {
    const number = numberOf(word);
    const { condition, pattern } = textTest(word);
    w.push(`(${[...SEARCHED.map((c) => `${c} ${condition}`), ...(number ? ["t.id LIKE ?"] : [])].join(" OR ")})`);
    binds.push(...SEARCHED.map(() => pattern), ...(number ? [`${number}%`] : []));
  }
  if (a.docs === "only") w.push("t.kind IN ('research','plan')");
  else if (a.docs === "hide") w.push("(t.kind IS NULL OR t.kind NOT IN ('research','plan'))");
  if (a.requests === "hide") w.push(`t.id NOT IN (SELECT id FROM tasks WHERE ${OWNER_REQUEST})`);
  if (withStatus && a.status?.length) { w.push(`t.status IN (${a.status.map(() => "?").join(",")})`); binds.push(...a.status); }
  return { sql: w.length ? w.join(" AND ") : "1", binds };
}

/** Where each of `ids` comes from (one query): his request itself, a piece of one, a plan or research file, the notes, else the manager. */
export function taskOrigins(db: Database, ids: readonly number[]): Map<number, StepFrom> {
  const rows = db.query<{ id: number; source: string; own: number; pid: number | null; ptitle: string | null; pkind: string | null; pown: number | null }, [string]>(
    `WITH o AS (SELECT id, title, kind, source, parent_id, (${OWNER_REQUEST}) AS own FROM tasks)
      SELECT t.id, t.source, t.own, p.id AS pid, p.title AS ptitle, p.kind AS pkind, p.own AS pown FROM o t LEFT JOIN o p ON p.id = t.parent_id
      WHERE t.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids));
  return new Map(rows.map((r): [number, StepFrom] => {
    if (r.own) return [r.id, { kind: "own" }];
    if (r.pown) return [r.id, { kind: "request", id: r.pid!, title: r.ptitle! }];
    if (r.pkind === "research" || r.pkind === "plan") return [r.id, { kind: "plan", title: r.ptitle! }];
    return [r.id, { kind: r.source === "brain" ? "notes" : "manager" }];
  }));
}

/**
 * One page of tasks, newest update first, keyset-paginated on (updated_at, id) so inserts never shift a page. Run and subtask
 * aggregates come from one join over the page and the newest run from one subquery per row on index task_runs_task; counts per status ignore the status filter. A malformed cursor throws.
 */
export function listTasks(db: Database, a: TasksListArgs): TaskPage {
  const limit = Math.min(TASKS_PAGE_MAX, Math.max(1, a.limit ?? TASKS_PAGE_DEFAULT));
  const shown = a.visible ? shownProjects(db) : null;
  const f = filters(a, true, shown);
  const cur = a.cursor ? parseCursor(a.cursor) : null;
  if (a.cursor && !cur) throw new Error(`tasks.list: bad cursor "${a.cursor}"`);
  const keyset = cur ? " AND (t.updated_at < ? OR (t.updated_at = ? AND t.id < ?))" : "";
  const rows = db.query<Row, SQLQueryBindings[]>(`WITH page AS (SELECT ${TASK_COLS} FROM tasks t WHERE ${f.sql}${keyset} ORDER BY t.updated_at DESC, t.id DESC LIMIT ?)
    SELECT p.*, COALESCE(r.n, 0) AS runs, r.tokens, r.agents, COALESCE(s.n, 0) AS subtasks, COALESCE(s.done, 0) AS subtasksDone,
      (SELECT json_object('name', name, 'role', role, 'model', model, 'wstatus', wstatus, 'startedAt', started_at, 'endedAt', ended_at, 'outcome', outcome)
        FROM task_runs WHERE task_id = p.id ORDER BY started_at DESC, run_key DESC LIMIT 1) AS lastRun FROM page p
    LEFT JOIN (SELECT task_id, COUNT(*) AS n, SUM(tokens) AS tokens, group_concat(agent_id) AS agents FROM task_runs WHERE task_id IN (SELECT id FROM page) GROUP BY task_id) r ON r.task_id = p.id
    LEFT JOIN (SELECT parent_id, COUNT(*) AS n, SUM(status = 'done') AS done FROM tasks WHERE parent_id IN (SELECT id FROM page) AND (kind IS NULL OR kind NOT IN ('research','plan')) AND source <> 'brain' GROUP BY parent_id) s ON s.parent_id = p.id
    ORDER BY p.updatedAt DESC, p.id DESC`).all(...f.binds, ...(cur ? [cur.at, cur.at, cur.id] : []), limit + 1);
  const shared = sharedAgents(db, rows.slice(0, limit).flatMap((r) => (r.agents ? String(r.agents).split(",") : [])));
  // A worker that ran on several tasks: its requests cannot be split between them, so none of them gets its agent ids (no $).
  const items = rows.slice(0, limit).map(({ agents, lastRun, ...r }) => {
    const ids: string[] = agents ? String(agents).split(",") : [];
    return { ...rowTask(r), agentIds: ids.some((id) => shared.has(id)) ? [] : ids, lastRun: lastRun ? JSON.parse(lastRun) : null } as TaskListItem;
  });
  if (a.requests === "hide") {
    const origins = taskOrigins(db, items.map((i) => i.id));
    for (const i of items) i.from = origins.get(i.id);
  }
  const last = items.at(-1);
  const c = filters(a, false, shown);
  const counts = emptyCounts();
  for (const r of db.query<{ status: TaskStatus; n: number }, SQLQueryBindings[]>(`SELECT t.status, COUNT(*) AS n FROM tasks t WHERE ${c.sql} GROUP BY t.status`).all(...c.binds)) counts[r.status] = r.n;
  return { items, next: rows.length > limit && last ? `${last.updatedAt}:${last.id}` : null, counts };
}

/** Of `ids`, the agent ids with runs on more than one task (one query for the page). */
function sharedAgents(db: Database, ids: readonly string[]): Set<string> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Set();
  return new Set(db.query<{ id: string }, string[]>(`SELECT agent_id AS id FROM task_runs WHERE agent_id IN (${uniq.map(() => "?").join(",")})
    GROUP BY agent_id HAVING COUNT(DISTINCT task_id) > 1`).all(...uniq).map((r) => r.id));
}

/** Inserts a run, or refreshes its worker fields (a resume clears ended_at and outcome). */
export function upsertRun(db: Database, r: Omit<TaskRun, "outcome" | "endedAt" | "tokens" | "evidence" | "commits"> & Partial<Pick<TaskRun, "evidence" | "commits">>): void {
  db.run(`INSERT INTO task_runs (manager_id, run_key, task_id, agent_id, name, role, model, wstatus, link, rid, commits, evidence, started_at, resumed_at, aside)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(manager_id, run_key) DO UPDATE SET agent_id = COALESCE(excluded.agent_id, agent_id),
      name = COALESCE(excluded.name, name), model = COALESCE(excluded.model, model), wstatus = excluded.wstatus, rid = COALESCE(excluded.rid, rid),
      ends = CASE WHEN ends IS NULL AND ended_at IS NOT NULL THEN json_array(ended_at) ELSE ends END,
      ended_at = NULL, outcome = NULL, resumed_at = COALESCE(excluded.resumed_at, resumed_at), aside = excluded.aside`,
  [r.managerId, r.runKey, r.taskId, r.agentId, r.name, r.role, r.model, r.wstatus, r.link, r.rid, JSON.stringify(r.commits ?? []), r.evidence ? JSON.stringify(r.evidence) : null, r.startedAt, r.resumedAt ?? null,
    r.aside ? 1 : 0]);
}

/** Updates an open run's status and evidence snapshot; an ended run's evidence stays frozen. */
export function refreshRun(db: Database, managerId: string, runKey: string, wstatus: string, evidence: RunEvidence | null): void {
  db.run(`UPDATE task_runs SET wstatus = ?, evidence = COALESCE(?, evidence), commits = COALESCE(?, commits) WHERE manager_id = ? AND run_key = ? AND ended_at IS NULL`,
    [wstatus, evidence ? JSON.stringify(evidence) : null, evidence ? JSON.stringify(evidence.commits) : null, managerId, runKey]);
}

/** Ends an open run with its outcome; returns false when it had already ended. */
export function endRun(db: Database, managerId: string, runKey: string, end: Pick<TaskRun, "outcome" | "endedAt" | "tokens">): boolean {
  return db.run("UPDATE task_runs SET outcome = ?, ended_at = ?, ends = json_insert(COALESCE(ends, '[]'), '$[#]', ?), tokens = ? WHERE manager_id = ? AND run_key = ? AND ended_at IS NULL",
    [end.outcome, end.endedAt, end.endedAt, end.tokens, managerId, runKey]).changes > 0;
}

export function runsOf(db: Database, taskId: number): TaskRun[] {
  return db.query<Row, [number]>(`SELECT ${RUN_COLS} FROM task_runs WHERE task_id = ? ORDER BY started_at, run_key`).all(taskId).map(rowRun);
}

/** A manager's runs that have not ended. */
export function openRuns(db: Database, managerId: string): TaskRun[] {
  return db.query<Row, [string]>(`SELECT ${RUN_COLS} FROM task_runs WHERE manager_id = ? AND ended_at IS NULL ORDER BY started_at`).all(managerId).map(rowRun);
}
