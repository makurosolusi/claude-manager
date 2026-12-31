import { CliError } from "../cli.error.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { isMinutes, MINUTES_MAX } from "../tasks/tasks.size.ts";
import { TASK_STATUSES, type TaskPriority, type TaskStatus } from "../tasks/tasks.types.ts";
import { pathOfId } from "./privacy.state.ts";

// The inbox and document writes of /api/tasks: file, merge or question an owner request, create a research or plan file,
// promote a research to a plan, close one with a reason. Shapes only; the host checks lengths, titles and duplicates.

export const INBOX_FILE = "/api/tasks/inbox/file";
export const DOCS = "/api/tasks/docs";
export const INBOX = "/api/tasks/inbox";
const BAD_REQUEST = 400;
export const ID_MAX = 128;
const IDS_MAX = 10;
const REASON_MAX = 2000;
const PRIORITIES: readonly number[] = [0, 1, 2, 3];
const ACTIONS = ["task", "merge", "question", "drop"] as const;
const DOC_KINDS = ["research", "plan"] as const;

export type Plan = { verb: string; args: unknown };
export const fail = (error: string) => Response.json({ error }, { status: BAD_REQUEST });
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown, max = ID_MAX): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const taskId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** The real folder of a `cwd` the page sent (a privacy-masked root id names a folder only here), or a 400. */
export function cwdOf(v: unknown): string | Response {
  if (!str(v, 4096)) return fail("cwd is required");
  try {
    return pathOfId(v);
  } catch (err) {
    if (err instanceof CliError) return fail(err.message);
    throw err;
  }
}

/** `tasks.inbox` args from the query, or a 400. */
export function inboxArgs(q: URLSearchParams, project: string | undefined): Plan | Response {
  const raw = q.get("limit");
  const limit = raw === null || raw === "" ? undefined : /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (limit !== undefined && !(limit >= 1 && limit <= 50)) return fail("limit must be 1 to 50");
  const manager = q.get("manager");
  if (manager && !isSafeSessionId(manager)) return fail("invalid manager id");
  return { verb: "tasks.inbox", args: { managerId: manager || undefined, project, limit, visible: q.get("visible") === "1" || undefined } };
}

function fileArgs(b: Record<string, unknown>, by: string): Plan | Response {
  const ids = b.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > IDS_MAX || !ids.every(taskId)) return fail(`ids: expected 1 to ${IDS_MAX} inbox ids`);
  if (!ACTIONS.includes(b.action as (typeof ACTIONS)[number])) return fail(`action: expected one of ${ACTIONS.join(", ")}`);
  if (b.title !== undefined && !str(b.title, 100_000)) return fail("title: expected a non-empty string");
  if (b.body !== undefined && typeof b.body !== "string") return fail("body: expected a string");
  if (b.into !== undefined && !taskId(b.into)) return fail("into: expected a task id");
  if (b.action === "merge" && b.into === undefined) return fail("into: required to merge");
  if (b.priority !== undefined && (typeof b.priority !== "number" || !PRIORITIES.includes(b.priority))) return fail("priority: expected 0 (urgent) to 3 (low)");
  if (b.force !== undefined && typeof b.force !== "boolean") return fail("force: expected true or false");
  if (b.wishes !== undefined && !(Array.isArray(b.wishes) && b.wishes.every((w) => typeof w === "string"))) return fail("wishes: expected a list of strings");
  if (b.answer !== undefined && typeof b.answer !== "string") return fail("answer: expected a string");
  if (b.stillWrong !== undefined && typeof b.stillWrong !== "boolean") return fail("stillWrong: expected true or false");
  if (b.minutes !== undefined && !isMinutes(b.minutes)) return fail(`minutes: expected a whole number from 1 to ${MINUTES_MAX}`);
  return { verb: "tasks.file", args: { ids, action: b.action, title: b.title, body: b.body, into: b.into, priority: b.priority as TaskPriority | undefined, force: b.force, wishes: b.wishes, answer: b.answer, stillWrong: b.stillWrong, minutes: b.minutes, by } };
}

const DECISIONS = ["later", "keep", "continue", "drop", "reopen", "accept", "undo"] as const;

/** `tasks.decide` args of POST /api/tasks/:id/decide, or a 400. `by` is the server's; one in the body is ignored. */
export function decidePlan(id: number, b: Record<string, unknown>, by: string): Plan | Response {
  if (!DECISIONS.includes(b.act as (typeof DECISIONS)[number])) return fail(`act: expected one of ${DECISIONS.join(", ")}`);
  if (!TASK_STATUSES.includes(b.from as TaskStatus)) return fail(`from: expected one of ${TASK_STATUSES.join(", ")}`);
  if (b.until !== undefined && !Number.isSafeInteger(b.until)) return fail("until: expected epoch milliseconds");
  if (b.why !== undefined && typeof b.why !== "string") return fail("why: expected a string");
  return { verb: "tasks.decide", args: { id, act: b.act, from: b.from, until: b.until, why: b.why, by } };
}

/** `tasks.rename` args of POST /api/tasks/:id/rename, or a 400. The title's shape is the host's rule. */
export function renamePlan(id: number, b: Record<string, unknown>, by: string): Plan | Response {
  if (!str(b.title, 100_000)) return fail("title: expected a non-empty string");
  if (b.label !== undefined && typeof b.label !== "string") return fail("label: expected a string");
  return { verb: "tasks.rename", args: { id, title: b.title, label: b.label, by } };
}

/** The id segment is any short word here so the route reaches its 400 for a non-number; the number is checked in the plan. */
const DOC_ACTION = /^\/api\/tasks\/(\w{1,9})\/(promote|close)$/;
/** True for POST /api/tasks/inbox/file, /api/tasks/docs and /api/tasks/:id/(promote|close). */
export const isDocWrite = (path: string): boolean => path === INBOX_FILE || path === DOCS || DOC_ACTION.test(path);

/** The plan of a write for which `isDocWrite` is true, or a 400. */
export function inboxWritePlan(path: string, body: unknown, by: string): Plan | Response {
  const b = isObject(body) ? body : {};
  if (path === INBOX_FILE) return fileArgs(b, by);
  if (path === DOCS) {
    const cwd = cwdOf(b.cwd);
    if (cwd instanceof Response) return cwd;
    if (!DOC_KINDS.includes(b.kind as (typeof DOC_KINDS)[number])) return fail(`kind: expected one of ${DOC_KINDS.join(", ")}`);
    return str(b.title, 100_000) ? { verb: "tasks.doc.new", args: { cwd, kind: b.kind, title: b.title } } : fail("title: expected a non-empty string");
  }
  const [, seg, action] = DOC_ACTION.exec(path)!;
  if (!/^\d+$/.test(seg!)) return fail("id: expected a task id");
  const id = Number(seg);
  if (action === "promote") return { verb: "tasks.doc.promote", args: { id } };
  return str(b.reason, REASON_MAX) ? { verb: "tasks.doc.close", args: { id, reason: b.reason } } : fail("reason: expected a non-empty string");
}
