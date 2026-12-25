import type { Database } from "bun:sqlite";
import { stripPointing } from "./pointing.line.ts";
import { splitReply } from "./reply.line.ts";
import { addHistory, getTask } from "./tasks.store.ts";
import { TASK_COMMENT_MAX, type InboxChannel, type Task } from "./tasks.types.ts";

// A reply to one task's part of an answer (`about T-n` in its block) is written on that task as his comment.

const REPLIED = "owner replied to this task";
const WITHDRAWN = "owner took this message back";
/** History `ref` of the comment a message left, and of the row that says he took it back. */
const refOf = (uuid: string): string => `reply:${uuid}`;

/** The owner's request of this project that a reply is about, open or closed; else null. */
export function repliedTask(db: Database, project: string, text: string): Task | null {
  const n = splitReply(text).reply?.task;
  const t = n ? getTask(db, n) : null;
  return t && t.project === project && t.source === "owner" && t.parentId === null && (t.kind ?? "request") === "request" ? t : null;
}

/** What this message left on the task: his comment, one he took back since, or nothing (null). */
export function replyOn(db: Database, taskId: number, uuid: string): "held" | "withdrawn" | null {
  const rows = db.query<{ why: string | null }, [number, string]>("SELECT why FROM task_history WHERE task_id = ? AND ref = ?").all(taskId, refOf(uuid));
  return !rows.length ? null : rows.some((r) => r.why === WITHDRAWN) ? "withdrawn" : "held";
}

/** Writes his words on the request his reply is about, once per message. Its status stays as it is. */
export function noteReply(db: Database, a: { project: string; uuid: string; text: string; channel: InboxChannel }, now: number): void {
  if (a.channel === "backfill") return;
  const task = repliedTask(db, a.project, a.text);
  const said = stripPointing(a.text);
  if (!task || !said) return;
  db.transaction(() => {
    if (replyOn(db, task.id, a.uuid)) return;
    addHistory(db, task.id, { kind: "comment", new: said.slice(0, TASK_COMMENT_MAX), why: REPLIED, ref: refOf(a.uuid) }, `owner:${a.channel}`, now);
  }).immediate();
}

/** He took the message back. History only grows (triggers in tasks.db.ts), so his comment stays and one row after it says so. */
export function withdrawReply(db: Database, uuid: string, now: number): void {
  db.transaction(() => {
    const id = db.query<{ id: number }, [string]>("SELECT task_id AS id FROM task_history WHERE ref = ? LIMIT 1").get(refOf(uuid))?.id;
    if (id !== undefined && replyOn(db, id, uuid) === "held") addHistory(db, id, { kind: "comment", new: WITHDRAWN, why: WITHDRAWN, ref: refOf(uuid) }, "host", now);
  }).immediate();
}
