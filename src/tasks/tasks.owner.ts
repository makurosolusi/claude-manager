import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { OWNER_ASSIGNEE } from "../host/drive.rules.ts";
import { handToTeam, parkAgain } from "./tasks.parked.ts";
import { projectKeyIn, type SameFolder } from "./tasks.samefolder.ts";
import type { TasksHost } from "./tasks.sync.ts";
import { addHistory, applyStep, closesWith, closeWith, getTask, lastMove, openStepsOf, requestOf, updateFields, upsertTask, UNDONE } from "./tasks.store.ts";
import { PRIORITY_LABELS, TASK_BODY_MAX, TASK_COMMENT_MAX, TASK_STATUSES, TASK_TITLE_MAX, BOUNCE_WHY, isMaterial, isOpen, taskRef, type Task, type TaskPriority, type TaskStatus } from "./tasks.types.ts";
import type { TasksVerbs } from "./tasks.verbs.types.ts";

// The owner's writes from the Tasks page (plan §9 as changed by §18.16): create, priority, status, assign and comment. Each writes history and
// reaches the manager as a host note; they are not owner orders, so they never unlock push, deploy or release.

/** Longest body or comment text a note to the manager carries; the full text stays in the task. */
const NOTE_TEXT_MAX = 1000;
/** Longest task title a comment or priority note quotes. */
const NOTE_TITLE_MAX = 80;
const BY_RE = /^owner:[^\s]{1,80}$/;
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

export interface OwnerDeps {
  db: Database;
  host: TasksHost;
  log: (line: string) => void;
  now: () => number;
  /** The manager's budget is paused: a new task waits as a note instead of waking it. */
  budgetPaused: (managerId: string) => boolean;
  /** Finds the project of a folder spelled another way; without it only keys merged before are found. */
  same?: SameFolder;
}

type Args<V extends keyof TasksVerbs> = TasksVerbs[V]["args"];
type Result<V extends keyof TasksVerbs> = TasksVerbs[V]["result"];

/** `v` without control characters (newlines kept unless `oneLine`), trimmed; 400 when empty or longer than `max`. */
export function cleanText(v: unknown, what: string, max: number, oneLine = false): string {
  if (typeof v !== "string") throw new CliError(`${what} must be a string`);
  const s = (oneLine ? v.replace(/[\r\n\t]+/g, " ") : v.replace(/\r\n?/g, "\n")).replace(CONTROLS, "").trim();
  if (!s) throw new CliError(`${what} must not be empty`);
  if (s.length > max) throw new CliError(`${what} is longer than ${max} characters`);
  return s;
}

const byOf = (by: unknown): string => {
  if (typeof by !== "string" || !BY_RE.test(by)) throw new CliError('by must be "owner:<device id|loopback>"');
  return by;
};
const priorityOf = (p: unknown): TaskPriority => {
  if (p !== 0 && p !== 1 && p !== 2 && p !== 3) throw new CliError("priority must be 0 (urgent), 1 (high), 2 (normal) or 3 (low)");
  return p;
};
const statusOf = (s: unknown): TaskStatus => {
  if (!TASK_STATUSES.includes(s as TaskStatus)) throw new CliError(`status must be one of: ${TASK_STATUSES.join(", ")}`);
  return s as TaskStatus;
};
const taskOf = (db: Database, id: unknown): Task => {
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1) throw new CliError("id must be a task number");
  const t = getTask(db, id);
  if (!t) throw new CliError(`no task ${taskRef(id)}`, 1, "not_found");
  return t;
};
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export const createNote = (t: Task): string =>
  `[claude-manager] Task ${taskRef(t.id)} from the owner (priority ${PRIORITY_LABELS[t.priority]}): ${t.title}\n${t.body ? `${cut(t.body, NOTE_TEXT_MAX)}\n` : ""}` +
  `Put "task: ${taskRef(t.id)}" in the brief of the worker you give it to.`;
export const commentNote = (t: Task, text: string): string =>
  `[claude-manager] Owner comment on task ${taskRef(t.id)} "${cut(t.title, NOTE_TITLE_MAX)}": ${cut(text, NOTE_TEXT_MAX)}`;
export const priorityNote = (t: Task): string =>
  `[claude-manager] Owner set task ${taskRef(t.id)} "${cut(t.title, NOTE_TITLE_MAX)}" to priority ${PRIORITY_LABELS[t.priority]}.`;

export const takeBackNote = (t: Task): string =>
  `[claude-manager] Owner took task ${taskRef(t.id)} "${cut(t.title, NOTE_TITLE_MAX)}" back from you; it is no longer yours.`;

export const statusNote = (t: Task, from: TaskStatus): string =>
  `[claude-manager] Owner moved task ${taskRef(t.id)} "${cut(t.title, NOTE_TITLE_MAX)}" from ${from} to ${t.status}.`;

/** The create, priority, status, assign and comment verbs. Delivery to the manager runs after the reply; a failure is logged with the task. */
export function ownerHandlers(d: OwnerDeps) {
  const deliver = (managerId: string, t: Task, text: string, wake: boolean) => {
    const sent = wake && !d.budgetPaused(managerId)
      ? d.host.send(managerId, text, crypto.randomUUID())
      : d.host.workerControl(managerId).note(text);
    void sent.catch((err: unknown) => d.log(`tasks: note on ${taskRef(t.id)} to manager ${managerId} failed: ${(err as Error).message}`));
  };
  const hasManager = (id: string | null) => !!id && d.host.list().some((m) => m.id === id);

  const create = (a: Args<"tasks.create">): Result<"tasks.create"> => {
    const by = byOf(a.by);
    if (typeof a.cwd !== "string" || !a.cwd.startsWith("/")) throw new CliError("cwd must be an absolute path");
    if (a.managerId !== undefined && (typeof a.managerId !== "string" || !hasManager(a.managerId))) throw new CliError(`no manager ${String(a.managerId).slice(0, 60)}`, 1, "not_found");
    const title = cleanText(a.title, "title", TASK_TITLE_MAX, true);
    const body = a.body === undefined || a.body === "" ? "" : cleanText(a.body, "body", TASK_BODY_MAX);
    const priority = a.priority === undefined ? undefined : priorityOf(a.priority);
    const parentId = a.parentId === undefined ? null : taskOf(d.db, a.parentId).id;
    const project = projectKeyIn(d.db, a.cwd, d.same ?? (() => false));
    const { task } = upsertTask(d.db, { project, cwd: a.cwd, managerId: a.managerId ?? null, scope: project, title, body, source: "owner", status: "todo", parentId,
      ...(priority === undefined ? {} : { priority }) }, by, d.now());
    if (a.managerId) deliver(a.managerId, task, createNote(task), true);
    return { task };
  };

  const priority = (a: Args<"tasks.priority">): Result<"tasks.priority"> => {
    const by = byOf(a.by);
    const t = taskOf(d.db, a.id);
    const p = priorityOf(a.priority);
    if (!updateFields(d.db, t.id, { priority: p }, by, d.now())) return { task: t };
    const task = getTask(d.db, t.id)!;
    if (hasManager(task.managerId)) deliver(task.managerId!, task, priorityNote(task), false);
    return { task };
  };

  const moveOf = (from: TaskStatus, to: TaskStatus) => `${from}>${to}`;
  /** What a status row's `ref` keeps of the task before an owner's move, for its Undo. */
  const HAD = "had:";
  /** The last move, when moving `t` to `to` takes it back and it was his. */
  const undoes = (t: Task, to: TaskStatus) => {
    const last = lastMove(d.db, t.id);
    return last && last.old === to && last.new === t.status && BY_RE.test(last.by) ? last : null;
  };

  /**
   * The owner's board move: any status, the owner's choice (no guard). `from` is the status the owner's board showed; when the
   * task has moved since (the ticker, the manager or another tab), 409 instead of overwriting the newer status. A task parked on
   * him is the team's from then on (tasks.parked.ts). Done on a step that waited on him also accepts its request, when that is in
   * review and only its plans and notes are still open (they close too); the Undo of the step takes all of it back.
   */
  const status = (a: Args<"tasks.status">): Result<"tasks.status"> => {
    const by = byOf(a.by);
    const t = taskOf(d.db, a.id);
    const to = statusOf(a.status);
    const from = statusOf(a.from);
    if (t.status !== from) throw new CliError(`task ${taskRef(t.id)} is ${t.status} now, not ${from}; reload and try again`, 1, "conflict");
    if (t.status === to) return { task: t };
    // Review back to In progress is the owner sending the work back: history why = BOUNCE_WHY, so analytics count it as "sent back".
    const histWhy = t.status === "review" && to === "in_progress" ? BOUNCE_WHY : null;
    const row = { kind: "status" as const, field: "status", old: t.status, new: to, why: histWhy };
    const request = t.parentId === null ? null : requestOf(d.db, t.id);
    d.db.transaction(() => {
      const undo = undoes(t, to);
      // His Undo button (`a.undo`) on his own last move puts back the reason and, through UNDONE, the time it had been there.
      const back = a.undo && undo && undo.by === by && !undo.ref?.startsWith(UNDONE) ? undo : null;
      const had = back?.ref?.startsWith(HAD) ? (JSON.parse(back.ref.slice(HAD.length)) as Pick<Task, "why" | "unverified">) : null;
      const ref = back ? `${UNDONE}${back.id}` : t.why || t.unverified ? `${HAD}${JSON.stringify({ why: t.why, unverified: t.unverified })}` : undefined;
      const step = { status: to, why: had?.why ?? null, ...(had ? { unverified: had.unverified } : {}), undo: a.undo === true, history: [{ ...row, ref }] };
      if (!applyStep(d.db, t, step, by, d.now())) throw new CliError(`task ${taskRef(t.id)} changed meanwhile; reload and try again`, 1, "conflict");
      if (to === "done" && t.assigneeName === OWNER_ASSIGNEE && request?.status === "review") {
        const rest = openStepsOf(d.db, request.id);
        if (rest.every(isMaterial)) {
          closeWith(d.db, request, t.id, "done", by, d.now());
          // A request closed with his step takes nothing along by itself (applyStep), so its plans and notes close here.
          for (const s of rest) {
            const as = closesWith(d.db, s, "done", by);
            if (as) closeWith(d.db, s, t.id, as, by, d.now());
          }
        }
      }
      if (undo && parkAgain(d.db, t.id, moveOf(to, from), by, d.now())) return;
      // Closed, or his Undo of a close: a task parked on him stays his, so that Undo brings it back.
      if (isOpen(to) && !(undo && !isOpen(from))) handToTeam(d.db, t.id, moveOf(from, to), by, d.now());
    }).immediate();
    const task = getTask(d.db, t.id)!;
    if (hasManager(task.managerId)) deliver(task.managerId!, task, statusNote(task, t.status), false);
    const now = request && getTask(d.db, request.id)!;
    if (now && now.status !== request.status && hasManager(now.managerId)) deliver(now.managerId!, now, statusNote(now, request.status), false);
    return { task };
  };

  /**
   * Gives an existing task to a manager of its project (backlog becomes todo) and wakes it, or with `managerId` null takes it back
   * with a note only. `from` is the manager the owner's page showed: 409 when it changed. The same manager again is only told again.
   * `back` is the give's `was.status`, for Undo: 409 when the task left todo meanwhile.
   */
  const assign = (a: Args<"tasks.assign">): Result<"tasks.assign"> => {
    const by = byOf(a.by);
    const t = taskOf(d.db, a.id);
    const { managerId: to, from, back } = a;
    if (to !== null && typeof to !== "string") throw new CliError("managerId must be a manager id or null");
    if (from !== null && typeof from !== "string") throw new CliError("from must be a manager id or null");
    if (back !== undefined && (back !== "backlog" || to !== null)) throw new CliError('back must be "backlog", and only when taking a task back');
    if (!isOpen(t.status)) throw new CliError(`task ${taskRef(t.id)} is closed (${t.status}), so it cannot be given to a manager`, 1, "conflict");
    if (to !== null) {
      const m = d.host.list().find((x) => x.id === to);
      if (!m) throw new CliError(`no manager ${to.slice(0, 60)}`, 1, "not_found");
      if (m.projectKey !== t.project) throw new CliError(`that manager works on another project than task ${taskRef(t.id)}`);
    }
    if (t.managerId !== from) throw new CliError(`task ${taskRef(t.id)} was given to someone else meanwhile; reload and try again`, 1, "conflict");
    if (back && t.status !== "todo") throw new CliError(`task ${taskRef(t.id)} is ${t.status} now, so it cannot go back to backlog; reload and try again`, 1, "conflict");
    if (to === from) {
      if (to !== null) deliver(to, t, createNote(t), true);
      return { task: t };
    }
    const next = back ?? (to !== null && t.status === "backlog" ? "todo" : t.status);
    d.db.transaction(() => {
      const now = d.now();
      d.db.run("UPDATE tasks SET manager_id = ?, updated_at = ? WHERE id = ?", [to, now, t.id]);
      addHistory(d.db, t.id, { kind: "field", field: "managerId", old: from, new: to }, by, now);
      if (next !== t.status) {
        const step = { status: next, why: t.why, unverified: t.unverified, history: [{ kind: "status" as const, field: "status", old: t.status, new: next }] };
        if (!applyStep(d.db, t, step, by, now)) throw new CliError(`task ${taskRef(t.id)} changed meanwhile; reload and try again`, 1, "conflict");
      }
      if (to === null) parkAgain(d.db, t.id, "assign", by, now);
      else handToTeam(d.db, t.id, "assign", by, now);
    }).immediate();
    const task = getTask(d.db, t.id)!;
    if (hasManager(from)) deliver(from!, task, takeBackNote(task), false);
    if (to !== null) deliver(to, task, createNote(task), true);
    return to !== null && next !== t.status ? { task, was: { status: "backlog" } } : { task };
  };

  const comment = (a: Args<"tasks.comment">): Result<"tasks.comment"> => {
    const by = byOf(a.by);
    const t = taskOf(d.db, a.id);
    const text = cleanText(a.text, "comment", TASK_COMMENT_MAX);
    const history = d.db.transaction(() => {
      const row = addHistory(d.db, t.id, { kind: "comment", new: text }, by, d.now());
      handToTeam(d.db, t.id, "comment", by, d.now()); // he said what he had to say; a question of its own stays open
      return row;
    }).immediate();
    if (hasManager(t.managerId)) deliver(t.managerId!, t, commentNote(t, text), false);
    return { history };
  };

  return { "tasks.create": create, "tasks.priority": priority, "tasks.status": status, "tasks.assign": assign, "tasks.comment": comment };
}
