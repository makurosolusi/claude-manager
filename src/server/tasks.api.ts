import { isAbsolute } from "node:path";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { SEARCH_MAX } from "../tasks/search.match.ts";
import { TASKS_PAGE_DEFAULT, TASKS_PAGE_MAX, TASK_STATUSES, type TaskPriority, type TaskStatus } from "../tasks/tasks.types.ts";
import { TIMELINE_FILTERS } from "../tasks/timeline.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { actedBy } from "./devices.store.ts";
import { callerOfRequest } from "./access.guard.ts";
import { hostDownResponse } from "./host.down.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { projectKeyOf } from "../host/pins.ts";
import { isPrivacy, maskDeep, pathFilter, privatePath } from "./privacy.state.ts";
import { checkRead, checkWrite } from "./write.guard.ts";
import { usualRequests } from "./request.usual.ts";
import { withTaskCost } from "./tasks.cost.ts";
import type { HostSample } from "../tasks/tasks.usual.ts";
import { briefOf } from "../tasks/tasks.brief.ts";
import type { TaskDetail, TaskPage } from "../tasks/tasks.types.ts";
import { cwdOf, decidePlan, fail, ID_MAX, INBOX, inboxArgs, inboxWritePlan, isDocWrite, isObject, renamePlan, str } from "./tasks.api.write.ts";

// /api/tasks: the task system over the host (it owns the database). GET list (paginated, keyset cursor), /analytics, /usual, /inbox,
// /requests, /requests/:id, /timeline, /timeline/projects, /:id, /:id/brief; POST create, /:id/priority, /:id/status, /:id/assign, /:id/comments, /:id/decide, /:id/rename, and (tasks.api.write.ts) /inbox/file, /docs, /:id/promote, /:id/close.
// The host validates lengths; this boundary checks shapes only.

const BASE = "/api/tasks";
const USUAL = `${BASE}/usual`;
const REQUESTS = `${BASE}/requests`;
const REQUEST_ITEM = /^\/api\/tasks\/requests\/(\d{1,9})$/;
const TIMELINE = `${BASE}/timeline`;
const TIMELINE_PROJECTS = `${TIMELINE}/projects`;
const ITEM = /^\/api\/tasks\/(\d{1,9})$/;
/** One task in short, by its number as people write it (`T-12` or `12`); any other word reaches the 400 that says so. */
const BRIEF = /^\/api\/tasks\/([^/]{1,40})\/brief$/;
// `\w`, as DOC_ACTION: the route parity scan has no all-digit ids; the host refuses a number that is none.
const WRITE = /^\/api\/tasks(\/(\w{1,9})\/(priority|status|assign|comments|decide|rename))?$/;
const NOT_FOUND = 404;
const FORBIDDEN = 403;
/** Analytics window when `since` is not given: 30 days. */
const ANALYTICS_DEFAULT_MS = 30 * 24 * 60 * 60 * 1000;
const PRIORITIES: readonly number[] = [0, 1, 2, 3];

/** Sends one verb to the host; injectable so tests need no socket. */
export type TasksHostCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
export const defaultTasksCall: TasksHostCaller = (req) => hostCall(req as HostCall);

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const uint = (v: string | null) => (v === null || v === "" ? undefined : /^\d+$/.test(v) ? Number(v) : NaN);

/** Host errors as HTTP: its own status passes through, host down is 503 + start-host. Anything else is a bug and rethrows. */
export function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

/**
 * `maskDeep`, except a project's `place.root`: the page sends it back as `project`, so it gets the name `projectParam`
 * resolves instead of a bare "[path]". A root that is no path (a project key without a known folder) is masked as any text.
 */
function maskAnswer(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskAnswer);
  if (!isObject(value)) return maskDeep(value);
  return Object.fromEntries(Object.entries(value).map(([k, v]) =>
    [k, k === "place" && isObject(v) && typeof v.root === "string" && isAbsolute(v.root) ? { ...(maskDeep(v) as object), root: privatePath(v.root) } : maskAnswer(v)]));
}

/** Replies; in privacy mode every path in it (cwd, branch, evidence files, titles) is masked like the other APIs do. */
const send = (call: TasksHostCaller, verb: string, args: unknown, shape: (r: unknown) => unknown = (r) => r) =>
  call({ verb, args }).then((r) => { const out = shape(r); return Response.json(isPrivacy() ? maskAnswer(out) : out); }, hostFailure);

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
  const docs = q.get("docs");
  if (docs && docs !== "only" && docs !== "hide") return fail("docs must be only or hide");
  const requests = q.get("requests");
  if (requests && requests !== "hide") return fail("requests must be hide");
  const pick = (k: string) => q.get(k)?.slice(0, ID_MAX) || undefined;
  return { requests: requests || undefined, limit, project: projectParam(q.get("project")), managerId: manager || undefined, agent: pick("agent"), status: status?.length ? status : undefined, q: searchOf(q), docs: docs || undefined, cursor: cursor || undefined, visible: q.get("visible") === "1" || undefined };
}

const searchOf = (q: URLSearchParams) => q.get("q")?.slice(0, SEARCH_MAX) || undefined;

/** `tasks.timeline` (one project) or `tasks.timeline.projects` args from the query, or a 400. */
function timelinePlan(path: string, q: URLSearchParams): { verb: string; args: unknown } | Response {
  const project = path === TIMELINE ? projectParam(q.get("project")) : undefined;
  if (path === TIMELINE && !project) return fail("project: required");
  const kind = q.get("kind");
  if (kind !== "requests" && kind !== "tasks") return fail("kind must be requests or tasks");
  const from = uint(q.get("from"));
  const to = uint(q.get("to"));
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from! >= to!) return fail("from and to must be whole epoch milliseconds with from before to");
  if (path === TIMELINE_PROJECTS) return { verb: "tasks.timeline.projects", args: { kind, from, to } };
  const state = q.get("state") ?? undefined;
  if (state !== undefined && !TIMELINE_FILTERS.some((s) => s === state)) return fail("state must be open, done or cancelled");
  return { verb: "tasks.timeline", args: { project, kind, from, to, cursor: q.get("cursor") ?? undefined, state, q: searchOf(q) } };
}

function readPlan(path: string, q: URLSearchParams): { verb: string; args: unknown } | Response {
  if (path === BASE) {
    const args = listArgs(q);
    return args instanceof Response ? args : { verb: "tasks.list", args };
  }
  if (path === `${BASE}/analytics`) {
    const since = uint(q.get("since")) ?? Date.now() - ANALYTICS_DEFAULT_MS;
    if (Number.isNaN(since)) return fail("since must be epoch milliseconds");
    return { verb: "tasks.analytics", args: { since, project: projectParam(q.get("project")), visible: q.get("visible") === "1" || undefined } };
  }
  if (path === USUAL) {
    const project = projectParam(q.get("project"));
    return project ? { verb: "tasks.usual", args: { project } } : fail("project: required");
  }
  if (path === REQUESTS) {
    const project = projectParam(q.get("project"));
    const tz = q.get("tz")?.slice(0, ID_MAX);
    const before = q.get("before") ?? undefined;
    if (!project && q.get("all") !== "1") return fail("project: required, or all=1");
    if (!tz) return fail("tz: required, a time zone such as Asia/Makassar");
    return { verb: "tasks.requests", args: { ...(project ? { project } : { all: true }), tz, before, q: searchOf(q) } };
  }
  const request = REQUEST_ITEM.exec(path);
  if (request) return { verb: "tasks.request", args: { id: Number(request[1]) } };
  if (path === TIMELINE || path === TIMELINE_PROJECTS) return timelinePlan(path, q);
  if (path === INBOX) return inboxArgs(q, projectParam(q.get("project")));
  const brief = BRIEF.exec(path);
  if (brief) return /^(?:t-)?\d{1,9}$/i.test(brief[1]!) ? { verb: "tasks.get", args: { id: Number(brief[1]!.replace(/^t-/i, "")) } } : fail("task: expected its number, such as T-12");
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
  const item = WRITE.exec(path)?.[2];
  if (item !== undefined && !/^\d+$/.test(item)) return fail("task: expected its number, such as 12");
  const id = Number(item);
  if (path.endsWith("/priority")) return priority === undefined ? fail("priority: required") : { verb: "tasks.priority", args: { id, priority: priority as TaskPriority, by } };
  if (path.endsWith("/status")) {
    const ok = (v: unknown) => TASK_STATUSES.includes(v as TaskStatus);
    if (!ok(b.status) || !ok(b.from)) return fail(`status and from: expected one of ${TASK_STATUSES.join(", ")}`);
    return { verb: "tasks.status", args: { id, status: b.status, from: b.from, by, ...(b.undo === true ? { undo: true } : {}) } };
  }
  if (path.endsWith("/assign")) {
    const ok = (v: unknown) => v === null || isSafeSessionId(v);
    if (!ok(b.managerId) || !ok(b.from)) return fail("managerId and from: expected a manager id or null");
    if (b.back !== undefined && b.back !== "backlog") return fail('back: expected "backlog"');
    return { verb: "tasks.assign", args: { id, managerId: b.managerId, from: b.from, by, ...(b.back ? { back: b.back } : {}) } };
  }
  if (path.endsWith("/decide")) return decidePlan(id, b, by);
  if (path.endsWith("/rename")) return renamePlan(id, b, by);
  if (path.endsWith("/comments")) return str(b.text, 100_000) ? { verb: "tasks.comment", args: { id, text: b.text, by } } : fail("text: expected a non-empty string");
  if (isDocWrite(path)) return inboxWritePlan(path, body, by);
  const cwd = cwdOf(b.cwd);
  if (cwd instanceof Response) return cwd;
  if (b.managerId !== undefined && !isSafeSessionId(b.managerId)) return fail("managerId: expected a manager id");
  if (!str(b.title, 100_000)) return fail("title: expected a non-empty string");
  if (b.body !== undefined && typeof b.body !== "string") return fail("body: expected a string");
  const parentId = b.parentId;
  if (parentId !== undefined && !(Number.isSafeInteger(parentId) && (parentId as number) > 0)) return fail("parentId: expected a task id");
  return { verb: "tasks.create", args: { cwd, managerId: b.managerId, title: b.title, body: b.body, priority, parentId, by } };
}

/** The module, with the host caller injectable for tests. */
export function makeTasksModule(call: TasksHostCaller): ApiModule {
  const isWritePath = (p: string) => WRITE.test(clean(p)) || isDocWrite(clean(p));
  return {
    matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
    isWrite: (method, p) => method === "POST" && isWritePath(p),
    read(db, url, req, session) {
      const denied = checkRead(req, session);
      if (denied) return denied;
      const plan = readPlan(clean(url.pathname), url.searchParams);
      if (plan instanceof Response) return plan;
      if (BRIEF.test(clean(url.pathname))) return send(call, plan.verb, plan.args, (r) => briefOf(r as TaskDetail));
      if (plan.verb === "tasks.usual") return send(call, plan.verb, plan.args, (r) => usualRequests(db, r as { samples: HostSample[] }));
      return send(call, plan.verb, plan.args, plan.verb === "tasks.list" ? (r) => withTaskCost(db, r as TaskPage) : undefined);
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(pathname) });
      if (!checked.ok) return checked.res;
      // The host verbs take the owner's actor as `owner:<device id|loopback>`.
      // A manager renames as itself (`app change tasks.rename`): the history names it and the host holds it to its own project.
      const sender = callerOfRequest(req);
      if (sender?.agent && clean(pathname).endsWith("/assign")) return Response.json({ error: "Only the owner gives a task to a manager. Ask them." }, { status: FORBIDDEN });
      const by = sender?.agent && clean(pathname).endsWith("/rename") ? sender.by : `owner:${actedBy(req)}`;
      const plan = writePlan(clean(pathname), checked.body, by);
      return plan instanceof Response ? plan : send(call, plan.verb, plan.args);
    },
  };
}

export const tasksModule: ApiModule = makeTasksModule(defaultTasksCall);
