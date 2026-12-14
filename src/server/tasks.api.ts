import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { TASKS_PAGE_DEFAULT, TASKS_PAGE_MAX, TASK_STATUSES, type TaskPriority, type TaskStatus } from "../tasks/tasks.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { actedBy } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { projectKeyOf } from "../host/pins.ts";
import { CliError } from "../cli.error.ts";
import { isPrivacy, maskDeep, pathFilter, pathOfId } from "./privacy.state.ts";
import { checkRead, checkWrite } from "./write.guard.ts";
import { withTaskCost } from "./tasks.cost.ts";
import type { TaskPage } from "../tasks/tasks.types.ts";

// /api/tasks: the task system over the host (it owns the database). GET list (paginated, keyset cursor), /analytics,
// /:id; POST create, /:id/priority, /:id/status, /:id/comments. The host validates lengths; this boundary checks shapes only.

const BASE = "/api/tasks";
const ITEM = /^\/api\/tasks\/(\d{1,9})$/;
const WRITE = /^\/api\/tasks(\/\d{1,9}\/(priority|status|comments))?$/;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const ID_MAX = 128;
/** Analytics window when `since` is not given: 30 days. */
const ANALYTICS_DEFAULT_MS = 30 * 24 * 60 * 60 * 1000;
const PRIORITIES: readonly number[] = [0, 1, 2, 3];

/** Sends one verb to the host; injectable so tests need no socket. */
export type TasksHostCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
export const defaultTasksCall: TasksHostCaller = (req) => hostCall(req as HostCall);

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (error: string) => Response.json({ error }, { status: BAD_REQUEST });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const uint = (v: string | null) => (v === null || v === "" ? undefined : /^\d+$/.test(v) ? Number(v) : NaN);
const str = (v: unknown, max = ID_MAX): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Host errors as HTTP: its own status passes through, host down is 503 + start-host. Anything else is a bug and rethrows. */
function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

/** Replies; in privacy mode every path in it (cwd, branch, evidence files, titles) is masked like the other APIs do. */
const send = (call: TasksHostCaller, verb: string, args: unknown, shape: (r: unknown) => unknown = (r) => r) =>
  call({ verb, args }).then((r) => { const out = shape(r); return Response.json(isPrivacy() ? maskDeep(out) : out); }, hostFailure);

/**
 * The project key the DB stores (`projectKeyOf(cwd)`) for a `project` filter: the page sends the open root's id, a path or a
 * privacy-masked name (`~/…`, `[path…]`); a value that is already a key passes as it is.
 */
export function projectParam(v: string | null): string | undefined {
  if (!v) return undefined;
  return /^[/~[]/.test(v) ? projectKeyOf(pathFilter(v)) : v.slice(0, ID_MAX);
}

/** `tasks.list` args from the query, or a 400. */
function listArgs(q: URLSearchParams): Record<string, unknown> | Response {
  const limit = uint(q.get("limit")) ?? TASKS_PAGE_DEFAULT;
  if (Number.isNaN(limit) || limit < 1 || limit > TASKS_PAGE_MAX) return fail(`limit must be 1 to ${TASKS_PAGE_MAX}`);
  const status = q.get("status")?.split(",").filter(Boolean);
  if (status?.some((s) => !TASK_STATUSES.includes(s as TaskStatus))) return fail(`status must be a list of: ${TASK_STATUSES.join(", ")}`);
  const manager = q.get("manager");
  if (manager && !isSafeSessionId(manager)) return fail("invalid manager id");
  const cursor = q.get("cursor");
  if (cursor && !/^\d{1,16}:\d{1,9}$/.test(cursor)) return fail("cursor must be the next value of the previous page");
  const pick = (k: string) => q.get(k)?.slice(0, ID_MAX) || undefined;
  return { limit, project: projectParam(q.get("project")), managerId: manager || undefined, agent: pick("agent"), status: status?.length ? status : undefined, q: pick("q"), cursor: cursor || undefined };
}

function readPlan(path: string, q: URLSearchParams): { verb: string; args: unknown } | Response {
  if (path === BASE) {
    const args = listArgs(q);
    return args instanceof Response ? args : { verb: "tasks.list", args };
  }
  if (path === `${BASE}/analytics`) {
    const since = uint(q.get("since")) ?? Date.now() - ANALYTICS_DEFAULT_MS;
    if (Number.isNaN(since)) return fail("since must be epoch milliseconds");
    return { verb: "tasks.analytics", args: { since, project: projectParam(q.get("project")) } };
  }
  const m = ITEM.exec(path);
  if (!m) return Response.json({ error: "not found" }, { status: NOT_FOUND });
  const historyBefore = uint(q.get("historyBefore"));
  if (Number.isNaN(historyBefore)) return fail("historyBefore must be the next value of the previous page");
  return { verb: "tasks.get", args: { id: Number(m[1]), historyBefore } };
}

/** The host verb and args of a validated write, or a 400. */
function writePlan(path: string, body: unknown, by: string): { verb: string; args: unknown } | Response {
  const b = isObject(body) ? body : {};
  const priority = b.priority;
  if (priority !== undefined && (typeof priority !== "number" || !PRIORITIES.includes(priority))) return fail("priority: expected 0 (urgent) to 3 (low)");
  const id = Number(/^\/api\/tasks\/(\d+)/.exec(path)?.[1]);
  if (path.endsWith("/priority")) return priority === undefined ? fail("priority: required") : { verb: "tasks.priority", args: { id, priority: priority as TaskPriority, by } };
  if (path.endsWith("/status")) {
    const ok = (v: unknown) => TASK_STATUSES.includes(v as TaskStatus);
    if (!ok(b.status) || !ok(b.from)) return fail(`status and from: expected one of ${TASK_STATUSES.join(", ")}`);
    return { verb: "tasks.status", args: { id, status: b.status, from: b.from, by } };
  }
  if (path.endsWith("/comments")) return str(b.text, 100_000) ? { verb: "tasks.comment", args: { id, text: b.text, by } } : fail("text: expected a non-empty string");
  if (!str(b.cwd, 4096)) return fail("cwd is required");
  let cwd: string;
  try {
    cwd = pathOfId(b.cwd); // a privacy-masked root id names a real folder only here
  } catch (err) {
    if (err instanceof CliError) return fail(err.message);
    throw err;
  }
  if (b.managerId !== undefined && !isSafeSessionId(b.managerId)) return fail("managerId: expected a manager id");
  if (!str(b.title, 100_000)) return fail("title: expected a non-empty string");
  if (b.body !== undefined && typeof b.body !== "string") return fail("body: expected a string");
  const parentId = b.parentId;
  if (parentId !== undefined && !(Number.isSafeInteger(parentId) && (parentId as number) > 0)) return fail("parentId: expected a task id");
  return { verb: "tasks.create", args: { cwd, managerId: b.managerId, title: b.title, body: b.body, priority, parentId, by } };
}

/** The module, with the host caller injectable for tests. */
export function makeTasksModule(call: TasksHostCaller): ApiModule {
  const isWritePath = (p: string) => WRITE.test(clean(p));
  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: (method, p) => method === "POST" && isWritePath(p),
    read(db, url, req, session) {
      const denied = checkRead(req, session);
      if (denied) return denied;
      const plan = readPlan(clean(url.pathname), url.searchParams);
      if (plan instanceof Response) return plan;
      return send(call, plan.verb, plan.args, plan.verb === "tasks.list" ? (r) => withTaskCost(db, r as TaskPage) : undefined);
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(pathname) });
      if (!checked.ok) return checked.res;
      // The host verbs take the owner's actor as `owner:<device id|loopback>`.
      const plan = writePlan(clean(pathname), checked.body, `owner:${actedBy(req)}`);
      return plan instanceof Response ? plan : send(call, plan.verb, plan.args);
    },
  };
}

export const tasksModule: ApiModule = makeTasksModule(defaultTasksCall);
