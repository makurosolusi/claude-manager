import type { Database } from "bun:sqlite";
import { withoutMarks } from "../attachments/picture.marks.ts";
import { CliError } from "../cli.error.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { saidInCircles, workedOn } from "../rethink/rethink.facts.ts";
import type { ChannelOrigin } from "../telegram/telegram.types.ts";
import { shortBlock } from "./matter.line.ts";
import { stripPointing } from "./pointing.line.ts";
import { splitReply, stripReply } from "./reply.line.ts";
import { isPlainQuestion } from "./tasks.autofile.ts";
import { holdOf } from "./tasks.decide.ts";
import { bestContained } from "./tasks.link.ts";
import { repliedTask, replyOn, withdrawReply } from "./tasks.reply.ts";
import { isMinutes, MINUTES_HELP } from "./tasks.size.ts";
import { addHistory, applyStep, getTask, listTasks, requestOf, runsOf, setLabel, setOrigin, shownProjects, updateFields, upsertTask } from "./tasks.store.ts";
import type { TasksHost } from "./tasks.sync.ts";
import type { MessageTask } from "./tasks.verbs.types.ts";
import {
  INBOX_TEXT_MAX, OPEN_STATUSES, REQUEST_NUDGE_MS, REQUEST_TITLE_MAX, REQUEST_TITLE_MIN, TASK_BODY_MAX, TASK_COMMENT_MAX, taskRef,
  type InboxChannel, type InboxItem, type InboxState, type Task, type TaskPriority,
} from "./tasks.types.ts";
import { addWishes, checkWishes, mergeWishes } from "./tasks.wishes.ts";

// Owner messages as requests (plan A): the host captures every web and Telegram message into task_inbox; the manager files each
// one as a new task, a merge into an open task, or a question. Inbox rows are not board cards.

const ACKS = new Set(["ok", "oke", "okay", "ya", "yes", "y", "lanjut", "sip", "siap", "thanks", "thx", "makasih", "terima", "kasih"]);
const ACK_WORDS_MAX = 3;
const MIN_TITLE_WORDS = 3;
const NUDGE_ROWS_MAX = 5;
const BY_MESSAGE_MAX = 200;
/** A title that points back at an earlier sentence (the tail of a split note) is not standalone. */
const FRAGMENT_RE = /^(it|this|that|them|those|these|also|and|but|then|so|do (it|that|this)|and then)\b/i;
const COLS = `id, manager_id AS managerId, project, cwd, channel, msg_uuid AS msgUuid, text, at, state, task_id AS taskId,
  nudged_at AS nudgedAt, filed_at AS filedAt, filed_by AS filedBy`;

const conflict = (msg: string, code?: string) => new CliError(msg, 1, "conflict", code);
/** `CliError.code` of the 409 for a merge into a task that is no longer open, so a caller can tell it from a duplicate. */
export const TARGET_CLOSED = "target-closed";

/** A 409 that carries the open task the request seems to repeat. */
export class DuplicateRequest extends CliError {
  constructor(readonly existing: Task) {
    super(`this looks like ${taskRef(existing.id)} "${existing.title}"; merge into it, or pass force to file a new task`, 1, "conflict");
  }
}

/** True for a message that is not a request: a flagged question, `?...`, a slash command, a short acknowledgement, or pictures without a word (their marks and a reply's quote aside). */
export function skipsInbox(text: string, question?: boolean): boolean {
  const t = withoutMarks(stripReply(text)).trim();
  if (!t || question || t.startsWith("?") || t.startsWith("/")) return true;
  const words = t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  return words.length <= ACK_WORDS_MAX && words.every((w) => ACKS.has(w));
}

export interface CaptureArgs { managerId: string; project: string; cwd: string; uuid: string; text: string; channel: InboxChannel; question?: boolean }

/** `tasks.capture`: stores an owner message unless a skip rule or the message uuid (already captured) says no. */
export function capture(db: Database, a: CaptureArgs, now: number): { captured: boolean; id?: number } {
  if (skipsInbox(a.text, a.question)) return { captured: false };
  const about = repliedTask(db, a.project, a.text);
  if (about && replyOn(db, about.id, a.uuid) === "withdrawn") return { captured: false }; // told again after he took it back
  const row = db.query<{ id: number }, [string, string, string, string, string, string, number]>(`INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(msg_uuid) DO NOTHING RETURNING id`)
    .get(a.managerId, a.project, a.cwd, a.channel, a.uuid, shortBlock(a.text.trim()).slice(0, INBOX_TEXT_MAX), now);
  return row ? { captured: true, id: row.id } : { captured: false };
}

/** Drops the row of a message its owner took back, unless somebody filed it already, and says so on the task it replied to. True when the row went. */
export function uncapture(db: Database, managerId: string, uuid: string, now = Date.now()): boolean {
  const gone = db.run("DELETE FROM task_inbox WHERE msg_uuid = ? AND manager_id = ? AND state = 'open'", [uuid, managerId]).changes > 0;
  withdrawReply(db, uuid, now);
  return gone;
}

/** Inbox rows, oldest first; `state` defaults to open. */
export function listInbox(db: Database, a: { managerId?: string; project?: string; state?: InboxState; limit?: number; visible?: boolean }): InboxItem[] {
  const w = ["state = ?"];
  const binds: (string | number)[] = [a.state ?? "open"];
  if (a.managerId) { w.push("manager_id = ?"); binds.push(a.managerId); }
  if (a.project) { w.push("project = ?"); binds.push(a.project); }
  if (a.visible) { w.push("project IN (SELECT value FROM json_each(?))"); binds.push(shownProjects(db)); }
  const limit = Math.min(50, Math.max(1, a.limit ?? 50));
  return db.query<InboxItem, (string | number)[]>(`SELECT ${COLS} FROM task_inbox WHERE ${w.join(" AND ")} ORDER BY at, id LIMIT ?`).all(...binds, limit);
}

/** `tasks.byMessage`: the task each owner message was filed as (filed or merged) with the commits of its runs; unfiled or unknown uuids are left out. */
export function tasksByMessage(db: Database, uuids: unknown): MessageTask[] {
  if (!Array.isArray(uuids) || uuids.length > BY_MESSAGE_MAX || uuids.some((u) => typeof u !== "string")) throw new CliError(`uuids must be a list of at most ${BY_MESSAGE_MAX} strings`);
  const wanted = [...new Set(uuids as string[])];
  if (!wanted.length) return [];
  const rows = db.query<{ uuid: string; taskId: number }, string[]>(`SELECT msg_uuid AS uuid, task_id AS taskId FROM task_inbox
    WHERE task_id IS NOT NULL AND msg_uuid IN (${wanted.map(() => "?").join(",")})`).all(...wanted);
  return rows.flatMap((r) => {
    const task = getTask(db, r.taskId);
    if (!task) return [];
    const commits = [...new Set(runsOf(db, task.id).flatMap((run) => run.evidence?.commits ?? []))];
    return [{ uuid: r.uuid, taskId: task.id, status: task.status, commits }];
  });
}

/** The one-line title of a new request, or a 400 saying what is wrong with it. */
export function checkTitle(raw: unknown): string {
  const t = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (t.length < REQUEST_TITLE_MIN || t.length > REQUEST_TITLE_MAX) throw new CliError(`title must be ${REQUEST_TITLE_MIN}-${REQUEST_TITLE_MAX} characters on one line`);
  if (t.split(" ").length < MIN_TITLE_WORDS) throw new CliError(`title must have at least ${MIN_TITLE_WORDS} words`);
  if (FRAGMENT_RE.test(t)) throw new CliError("title must stand alone: name the thing, not \"it\" or \"that\"");
  return t;
}

/** Longest short name of a request. */
export const LABEL_MAX = 24;

/** At most `max` characters, cut at a word (inside one only when the first is longer). */
export function cutWords(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.lastIndexOf(" ", max);
  return s.slice(0, cut > 0 ? cut : max);
}

/** One line of at most LABEL_MAX characters, cut at a word; "" for anything but text. */
export const shortName = (raw: unknown): string => cutWords(typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "", LABEL_MAX);

/** `tasks.rename`: a new title (and short name) for an owner request. The old title stays in history; `updated_at` does not move. */
export function renameRequest(db: Database, a: { id: number; title: string; label?: string; by: string }, now: number): { task: Task } {
  if (typeof a?.by !== "string" || !/^(owner:|telegram:|manager:)\S{1,80}$/.test(a.by)) throw new CliError("by must name the owner or a manager");
  const t = Number.isSafeInteger(a.id) ? getTask(db, a.id) : null;
  if (!t || t.source !== "owner") throw new CliError(`no request ${Number.isSafeInteger(a.id) ? taskRef(a.id) : "?"}`, 1, "not_found");
  const title = checkTitle(a.title);
  const label = shortName(a.label);
  db.transaction(() => {
    if (label) db.run("UPDATE tasks SET label = ? WHERE id = ?", [label, t.id]);
    if (title === t.title) return;
    db.run("UPDATE tasks SET title = ? WHERE id = ?", [title, t.id]);
    addHistory(db, t.id, { kind: "field", field: "title", old: t.title, new: title, ref: RENAMED }, a.by, now);
  }).immediate();
  return { task: getTask(db, t.id)! };
}

/** A manager, also as `owner:manager:<id>`: it filed through `app change tasks.file`, not the owner. */
const isManager = (by: string): boolean => /^(owner:)?manager:/.test(by);

/** True when the title the task has now was typed by the owner. */
function ownerTitled(db: Database, id: number): boolean {
  const by = db.query<{ by: string }, [number]>(`SELECT by FROM task_history WHERE task_id = ?
    AND (kind = 'created' OR (kind = 'field' AND field = 'title')) ORDER BY id DESC LIMIT 1`).get(id)?.by;
  return !!by && by.startsWith("owner:") && !isManager(by);
}

/**
 * The `tasks.rename` verb. A manager renames only a request of its own project, and never over a title the owner typed;
 * the owner renames any request.
 */
export function renameVerb(d: { db: Database; host: Pick<TasksHost, "list">; now: () => number }, a: Parameters<typeof renameRequest>[1]): { task: Task } {
  if (typeof a?.by === "string" && a.by.startsWith("manager:")) {
    const m = d.host.list().find((x) => `manager:${x.id}` === a.by);
    if (!m) throw new CliError("only a manager the host runs renames requests", 1, "not_found");
    const t = Number.isSafeInteger(a.id) ? getTask(d.db, a.id) : null;
    if (t && t.project !== m.projectKey) throw conflict(`${taskRef(t.id)} belongs to another project; nothing was renamed`);
    if (t && ownerTitled(d.db, t.id)) throw conflict(`${taskRef(t.id)} has a title the owner typed, so it stays as it is`);
  }
  return renameRequest(d.db, a, d.now());
}

/** History `ref` of a rename: it is no change of the work. */
export const RENAMED = "rename";

export interface FileArgs {
  ids: number[];
  action: "task" | "merge" | "question" | "drop";
  title?: string;
  /** The request's short name, for a new task or a merge into one without a name. */
  label?: string;
  body?: string;
  into?: number;
  priority?: TaskPriority;
  force?: boolean;
  /** The separate things he asks for, for a new task or a merge (tasks.wishes.ts). */
  wishes?: string[];
  /** The answer to a question, one line; a manager must give it. */
  answer?: string;
  /** For merge: he says finished work still fails (or false: a new wish); a manager must say it after ended work. */
  stillWrong?: boolean;
  /** For task and merge: the planned minutes of the whole request; absent from an older tool. */
  minutes?: number;
  by: string;
}
export interface FileDeps {
  db: Database;
  now: () => number;
  originOf?: (managerId: string, at: number) => ChannelOrigin | null;
  /** Called once a request is filed as a new task, with its manager and plain title (the chat title follows it). */
  onFiled?: (managerId: string, title: string) => void;
}

/** A row the host filed by itself that a manager may still file properly: renamed or merged, a question after all as anything. */
const hostFiled = (r: InboxItem, action: FileArgs["action"]): boolean =>
  r.filedBy === "host" && (r.state === "question" || (r.state === "filed" && (action === "task" || action === "merge")) || (r.state === "merged" && action === "merge"));

/** The rows `ids` that can be filed, all of one manager; 404 when one is missing, 409 when filed already (not by the host). */
function openRows(db: Database, ids: unknown, action: FileArgs["action"]): InboxItem[] {
  if (!Array.isArray(ids) || !ids.length || ids.length > 10 || ids.some((i) => !Number.isInteger(i))) throw new CliError("ids must be 1-10 inbox numbers");
  const rows = db.query<InboxItem, number[]>(`SELECT ${COLS} FROM task_inbox WHERE id IN (${ids.map(() => "?").join(",")})`).all(...(ids as number[]));
  if (rows.length !== new Set(ids).size) throw new CliError("no such inbox row", 1, "not_found");
  const shut = rows.find((r) => r.state !== "open" && !hostFiled(r, action));
  if (shut) throw conflict(`inbox row ${shut.id} is ${shut.state} already`);
  if (new Set(rows.map((r) => r.managerId)).size > 1) throw new CliError("ids must belong to one manager");
  return rows.sort((a, b) => a.id - b.id);
}

/** His words on the task they are merged into; a reply about it stands there already (`noteReply`). */
function mergedComment(db: Database, id: number, rows: readonly InboxItem[], a: FileArgs, now: number): void {
  const fresh = rows.filter((r) => replyOn(db, id, r.msgUuid) === null);
  const why = a.stillWrong ? "owner request merged: still wrong" : "owner request merged";
  if (fresh.length) addHistory(db, id, { kind: "comment", new: fresh.map((r) => r.text).join("\n\n").slice(0, TASK_COMMENT_MAX), why }, a.by, now);
}

/** `CliError.code` of the 409 for a merge after ended work that does not say `stillWrong`. */
export const STILL_WRONG_UNSAID = "still-wrong-unsaid";

/** Only the manager who reads his words knows whether they are about finished work, so it says so when there is some. */
function askStillWrong(db: Database, a: FileArgs, rows: readonly InboxItem[], into: number): void {
  if (a.action !== "merge" || a.stillWrong !== undefined || !isManager(a.by)) return;
  if (!workedOn(db, into, Math.max(...rows.map((r) => r.at)))) return;
  throw conflict("Say with stillWrong whether he means that finished work still fails (true) or asks for something new (false).", STILL_WRONG_UNSAID);
}

/** Plans the request at the given minutes; merged into a step, they are those of the request above it. */
function planMinutes(db: Database, id: number, a: FileArgs, now: number): void {
  if (a.minutes !== undefined) updateFields(db, requestOf(db, id)?.id ?? id, { estMin: a.minutes }, a.by, now);
}

/** The `still_wrong` column of a filed row. */
const stillWrongColumn = (a: FileArgs): number | null => (a.stillWrong === undefined ? null : Number(a.stillWrong));

/** True when a row was sent under a "Discussing again" block naming this task: such an order may open it again. */
export const discussedAgain = (rows: readonly { text: string }[], id: number): boolean =>
  rows.some((r) => {
    const reply = splitReply(r.text).reply;
    return !!reply?.matter && reply.task === id;
  });

/** Sets a closed task that rows were merged into back to work; an open one stays as it is. Run inside the merge's transaction. */
function reopen(db: Database, id: number, by: string, now: number): void {
  const task = getTask(db, id)!;
  if (OPEN_STATUSES.includes(task.status)) return;
  applyStep(db, task, { status: "todo", why: null, history: [{ kind: "status", field: "status", old: task.status, new: "todo", ref: "decide:reopen" }] }, by, now);
}

const ANSWER_MAX = 300;

/** The answer kept with a question. A manager must give one, and may not call an order a question unless it forces it. */
function answerOf(rows: readonly InboxItem[], a: FileArgs): string | null {
  const manager = isManager(a.by);
  if (manager && !a.force && !rows.every((r) => isPlainQuestion(r.text))) {
    throw new CliError("this asks for more than a plain question: file it as a task, or merge it (force: true only when it asks for nothing)");
  }
  const answer = typeof a.answer === "string" ? a.answer.replace(/\s+/g, " ").trim() : "";
  if (answer.length > ANSWER_MAX || (manager && !answer)) throw new CliError(`give \`answer\`: what you told him, in one line of at most ${ANSWER_MAX} characters`);
  return answer ? redactSecrets(answer) : null;
}

/** `circles`, after a merge: the request's number when his words now hold its next coder. A failing check says nothing. */
function circlesAfter(d: FileDeps, taskId: number): { circles?: number } {
  try {
    const id = saidInCircles(d.db, taskId, d.now());
    return id === null ? {} : { circles: id };
  } catch (err) {
    console.error(`tasks: ${taskRef(taskId)} was filed, but not checked for going in circles: ${(err as Error).name}`); // the name only: a message can quote his words
    return {};
  }
}

/** `tasks.file`: files open rows as a new task (409 + the task when it repeats an open one), a merge, a question, or a drop. */
export function fileRows(d: FileDeps, a: FileArgs): { state: InboxState; task: Task | null; label?: string; kept?: true; circles?: number } {
  if (typeof a.by !== "string" || !a.by) throw new CliError("by must be set");
  if (a.stillWrong !== undefined && typeof a.stillWrong !== "boolean") throw new CliError("stillWrong must be true or false");
  if ((a.action === "task" || a.action === "merge") && a.minutes !== undefined && !isMinutes(a.minutes)) throw new CliError(MINUTES_HELP);
  const rows = openRows(d.db, a.ids, a.action);
  const first = rows[0]!;
  if ((a.action === "task" || a.action === "merge") && rows.some((r) => r.state === "filed" || r.state === "merged")) return refile(d, rows, a);
  const now = d.now();
  const close = (state: InboxState, taskId: number | null) => {
    for (const r of rows) d.db.run("UPDATE task_inbox SET state = ?, task_id = ?, filed_at = ?, filed_by = ? WHERE id = ?", [state, taskId, now, a.by, r.id]);
  };
  if (a.action === "question") {
    const answer = answerOf(rows, a);
    d.db.transaction(() => {
      close("question", null);
      for (const r of rows) d.db.run("UPDATE task_inbox SET answer = ? WHERE id = ?", [answer, r.id]);
    }).immediate();
    return { state: "question", task: null };
  }
  if (a.action === "drop") {
    close("dropped", null);
    return { state: "dropped", task: null };
  }
  const wishes = a.wishes === undefined ? null : checkWishes(a.wishes);
  const text = rows.map((r) => r.text).join("\n\n");
  const label = shortName(a.label);
  if (a.action === "merge") {
    const into = typeof a.into === "number" ? getTask(d.db, a.into) : null;
    if (!into) throw new CliError(`no task ${typeof a.into === "number" ? taskRef(a.into) : "?"} to merge into`, 1, "not_found");
    if (into.project !== first.project) throw new CliError(`${taskRef(into.id)} belongs to another project; merge only within the request's project`);
    if (!OPEN_STATUSES.includes(into.status) && !discussedAgain(rows, into.id)) throw conflict(`${taskRef(into.id)} is ${into.status}; file a new task instead`, TARGET_CLOSED);
    askStillWrong(d.db, a, rows, into.id);
    d.db.transaction(() => {
      mergeWishes(d.db, into, { texts: wishes, rows, old: true }, a.by, now);
      mergedComment(d.db, into.id, rows, a, now);
      reopen(d.db, into.id, a.by, now);
      planMinutes(d.db, into.id, a, now);
      if (label) setLabel(d.db, into.id, label);
      close("merged", into.id);
      for (const r of rows) d.db.run("UPDATE task_inbox SET still_wrong = ? WHERE id = ?", [stillWrongColumn(a), r.id]);
    }).immediate();
    return { state: "merged", task: getTask(d.db, into.id)!, ...circlesAfter(d, into.id) };
  }
  if (a.action !== "task") throw new CliError('action must be "task", "merge", "question" or "drop"');
  const title = checkTitle(a.title);
  const body = typeof a.body === "string" ? a.body.trim().slice(0, TASK_BODY_MAX) : "";
  if (!a.force) {
    const open = listTasks(d.db, { project: first.project, status: [...OPEN_STATUSES], limit: 200 }).items;
    const dup = bestContained(open, `${title} ${body}`);
    if (dup) throw new DuplicateRequest(dup);
  }
  const filed = d.db.transaction(() => {
    const { task, created } = upsertTask(d.db, { project: first.project, cwd: first.cwd, managerId: first.managerId, scope: first.project, title, body, source: "owner",
      extId: `req:${first.id}`, kind: "request", status: "todo", ...(a.priority === undefined ? {} : { priority: a.priority }), ...(a.minutes === undefined ? {} : { estMin: a.minutes }) }, a.by, now);
    // The owner's own words stay on the card, whatever title the manager wrote.
    if (created) addHistory(d.db, task.id, { kind: "comment", new: text.slice(0, TASK_COMMENT_MAX), why: "owner request" }, a.by, now);
    const origin = first.channel === "telegram" ? d.originOf?.(first.managerId, first.at) : null;
    if (origin) setOrigin(d.db, task.id, origin);
    if (label) setLabel(d.db, task.id, label);
    if (wishes) addWishes(d.db, task.id, wishes, a.by, now);
    close("filed", task.id);
    for (const r of rows) d.db.run("UPDATE task_inbox SET still_wrong = ? WHERE id = ?", [stillWrongColumn(a), r.id]);
    return { state: "filed" as const, task };
  }).immediate();
  d.onFiled?.(first.managerId, filed.task.title);
  return filed;
}

/**
 * `tasks.file` on rows the host filed: action task renames the host's task and makes it work (todo), merge moves the rows into
 * `into`. Other tasks the host made for these rows are cancelled as merged.
 */
function refile(d: FileDeps, rows: InboxItem[], a: FileArgs): { state: InboxState; task: Task; label?: string; kept?: true; circles?: number } {
  const merge = a.action === "merge";
  const wanted = merge ? a.into : rows.find((r) => r.state === "filed")?.taskId;
  const target = typeof wanted === "number" ? getTask(d.db, wanted) : null;
  if (!target) throw new CliError(merge ? `no task ${typeof wanted === "number" ? taskRef(wanted) : "?"} to merge into` : "these rows are merged already; merge them", 1, "not_found");
  if (target.project !== rows[0]!.project) throw new CliError(`${taskRef(target.id)} belongs to another project; merge only within the request's project`);
  if (!OPEN_STATUSES.includes(target.status) && !(merge && discussedAgain(rows, target.id))) throw conflict(`${taskRef(target.id)} is ${target.status}; file a new task instead`, TARGET_CLOSED);
  const kept = !merge && isManager(a.by) && ownerTitled(d.db, target.id);
  const title = merge || kept ? null : checkTitle(a.title);
  const label = shortName(a.label);
  const wishes = a.wishes === undefined ? null : checkWishes(a.wishes);
  const now = d.now();
  askStillWrong(d.db, a, rows, target.id);
  d.db.transaction(() => {
    const moved = rows.filter((r) => r.taskId !== target.id);
    mergeWishes(d.db, target, { texts: wishes, rows: moved, old: merge && moved.length > 0 }, a.by, now);
    if (title) renameRequest(d.db, { id: target.id, title, by: a.by }, now);
    if (label) setLabel(d.db, target.id, label);
    mergedComment(d.db, target.id, moved, a, now);
    if (merge) reopen(d.db, target.id, a.by, now);
    planMinutes(d.db, target.id, a, now);
    for (const r of rows) {
      d.db.run("UPDATE task_inbox SET state = ?, task_id = ?, filed_at = ?, filed_by = ?, still_wrong = COALESCE(?, still_wrong) WHERE id = ?", [r.taskId === target.id ? "filed" : "merged", target.id, now, a.by, stillWrongColumn(a), r.id]);
    }
    for (const id of new Set(moved.flatMap((r) => (r.state === "filed" && r.taskId ? [r.taskId] : [])))) {
      const old = getTask(d.db, id);
      if (!old || old.status !== "backlog" || holdOf(d.db, id) || runsOf(d.db, id).length) continue;
      applyStep(d.db, old, { status: "cancelled", why: null, result: "merged", history: [{ kind: "status", field: "status", old: old.status, new: "cancelled", why: `merged into ${taskRef(target.id)}` }] }, a.by, now);
    }
    if (!merge && target.status === "backlog" && !holdOf(d.db, target.id)) {
      const fresh = getTask(d.db, target.id)!;
      applyStep(d.db, fresh, { status: "todo", why: null, history: [{ kind: "status", field: "status", old: "backlog", new: "todo" }] }, a.by, now);
      if (a.priority !== undefined) updateFields(d.db, target.id, { priority: a.priority }, a.by, now);
    }
  }).immediate();
  const task = getTask(d.db, target.id)!;
  if (!merge) d.onFiled?.(rows[0]!.managerId, task.title);
  const named = d.db.query<{ label: string | null }, [number]>("SELECT label FROM tasks WHERE id = ?").get(target.id)?.label;
  return { state: merge ? "merged" : "filed", task, ...(named ? { label: named } : {}), ...(kept ? { kept } : {}), ...(merge ? circlesAfter(d, target.id) : {}) };
}

/** A row on one line; a reply to one task's part is "about T-n" and his own words, so the quote does not use up the room. */
function inboxLine(text: string): string {
  const task = splitReply(text).reply?.task;
  return (task ? `about ${taskRef(task)}: ${stripPointing(text)}` : text).replace(/\s+/g, " ").slice(0, 160);
}

/** The note a manager gets about its unfiled requests. */
export const nudgeNote = (rows: readonly InboxItem[]): string =>
  `[claude-manager] ${rows.length} owner request(s) are not filed yet. File each one (new task, merge into an open task, or question):\n` +
  rows.map((r) => `#${r.id}: ${inboxLine(r.text)}`).join("\n");

/** After a failed note to a manager, wait this long before the next try; the last step repeats. */
export const NUDGE_BACKOFF_MS: readonly number[] = [10_000, 60_000, 5 * 60_000];
/** Per database: manager id to the failures so far and the earliest next try. */
const backoff = new WeakMap<Database, Map<string, { fails: number; next: number }>>();

/**
 * One nudge per row, at most NUDGE_ROWS_MAX per manager per call, for rows unfiled for REQUEST_NUDGE_MS. A failed note is logged
 * and retried after NUDGE_BACKOFF_MS (10 s, 1 min, then every 5 min) instead of on every tick.
 */
export async function nudgeInbox(db: Database, host: Pick<TasksHost, "workerControl">, live: ReadonlySet<string>, now: number, log: (l: string) => void): Promise<void> {
  const due = db.query<{ managerId: string }, [number]>("SELECT DISTINCT manager_id AS managerId FROM task_inbox WHERE state = 'open' AND nudged_at IS NULL AND at <= ?").all(now - REQUEST_NUDGE_MS);
  const waits = backoff.get(db) ?? backoff.set(db, new Map()).get(db)!;
  for (const { managerId } of due) {
    if (!live.has(managerId) || now < (waits.get(managerId)?.next ?? 0)) continue;
    const rows = db.query<InboxItem, [string, number]>(`SELECT ${COLS} FROM task_inbox WHERE manager_id = ? AND state = 'open' AND nudged_at IS NULL AND at <= ? ORDER BY at, id LIMIT ${NUDGE_ROWS_MAX}`).all(managerId, now - REQUEST_NUDGE_MS);
    try {
      await host.workerControl(managerId).note(nudgeNote(rows));
      for (const r of rows) db.run("UPDATE task_inbox SET nudged_at = ? WHERE id = ?", [now, r.id]);
      waits.delete(managerId);
    } catch (err) {
      const fails = (waits.get(managerId)?.fails ?? 0) + 1;
      waits.set(managerId, { fails, next: now + NUDGE_BACKOFF_MS[Math.min(fails, NUDGE_BACKOFF_MS.length) - 1]! });
      log(`tasks: inbox nudge to manager ${managerId} failed (try ${fails}): ${(err as Error).message}`);
    }
  }
}

/** How long a message row is kept: "Your requests" shows it. INBOX_KEEP_MS is only the window habits reads. */
export const INBOX_ROW_KEEP_MS = 365 * 24 * 60 * 60_000;

/** Deletes inbox rows older than INBOX_ROW_KEEP_MS; an unfiled one is logged first, since it is a request nobody answered. */
export function pruneInbox(db: Database, now: number, log: (l: string) => void = () => undefined): number {
  const cutoff = now - INBOX_ROW_KEEP_MS;
  const open = db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM task_inbox WHERE state = 'open' AND at < ?").get(cutoff)!.n;
  if (open) log(`tasks: pruned ${open} unfiled inbox row(s) older than ${INBOX_ROW_KEEP_MS / 86_400_000} days`);
  return db.run("DELETE FROM task_inbox WHERE at < ?", [cutoff]).changes;
}
