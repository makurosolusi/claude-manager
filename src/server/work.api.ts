import type { Database } from "bun:sqlite";
import { basename } from "node:path";
import { managerSessions, type SpendSession } from "../budget/budget.sessions.ts";
import { agentInfo, type CallRow, dayOf, dayWindow, newestRequest, sessionInfo, stepRows, type WorkGroup, workGroups } from "../db/work.repository.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { loadState } from "../host/host.state.ts";
import { CENTRAL_NAME, isCentralRow } from "../web/lib/central.ts";
import type { WorkRowItem } from "../web/lib/work.client.ts";
import { type AuditDetail, type LogDetail, readLogDetail } from "../policy/audit.detail.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { TASKS_PAGE_MAX, type TaskPage, taskRef } from "../tasks/tasks.types.ts";
import { readWork, type LoggedItem } from "../work/work.log.ts";
import type { WorkItem, WorkResponse, WorkStep, WorkStepsResponse } from "../work/work.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS } from "./policy.api.ts";
import { isPrivacy, maskDeep, maskPaths, maskTitle, privatePath } from "./privacy.state.ts";
import { defaultTasksCall, type TasksHostCaller } from "./tasks.api.ts";

// GET /api/work: what every AI did, one row per helper or manager per day, plus background calls and small problems, newest
// first. GET /api/work/steps: one row's tool calls. Read-only, like /api/policy/audit and /api/decisions beside it.

export const WORK_PATH = "/api/work";
export const WORK_STEPS_PATH = `${WORK_PATH}/steps`;
export const WORK_PAGE = 30;
export const STEPS_PAGE = 50;
/** Session ids only bind to a query, so their length is all that is checked. */
const MAX_ID = 128;

type NamedManager = Pick<ReturnType<typeof loadState>["managers"][number], "id" | "callName" | "agent" | "central">;
export interface WorkDeps { call: TasksHostCaller; sessions: () => SpendSession[]; managers: () => readonly NamedManager[]; log: () => LoggedItem[]; level: () => LogDetail }
const DEFAULTS: WorkDeps = {
  call: defaultTasksCall, sessions: () => managerSessions(), managers: () => loadState().managers, log: () => readWork(), level: () => readLogDetail(),
};

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
/** Newest first, by time then id: the order of the list and of its cursor. */
const order = (a: { at: string; id: string }, b: { at: string; id: string }) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id);

function cursorOf(raw: string | null): { at: string; id: string } | undefined | null {
  if (!raw) return undefined;
  const cut = raw.indexOf("|");
  const at = raw.slice(0, cut);
  return cut > 0 && !Number.isNaN(Date.parse(at)) ? { at, id: raw.slice(cut + 1) } : null;
}

const text = (s: string) => redactSecrets(maskTitle(s) ?? "");

/** Task numbers by agent id, best effort: with the host down the rows show their titles alone. */
async function taskRefs(call: TasksHostCaller): Promise<Map<string, string>> {
  try {
    const page = (await call({ verb: "tasks.list", args: { limit: TASKS_PAGE_MAX } })) as TaskPage;
    const seen = new Map<string, string | null>();
    // A helper that ran on several tasks names none of them.
    for (const t of page.items) for (const id of t.agentIds ?? []) seen.set(id, seen.has(id) && seen.get(id) !== taskRef(t.id) ? null : taskRef(t.id));
    return new Map([...seen].filter((e): e is [string, string] => e[1] !== null));
  } catch (err) {
    if (err instanceof HostDownError || err instanceof HostCallError) return new Map();
    throw err;
  }
}

function describe(db: Database, groups: readonly WorkGroup[], refs: Map<string, string>, managers: readonly NamedManager[]): WorkRowItem[] {
  // Empty when the manager has no name of its own: the row then keeps the role's.
  const names = new Map(managers.map((m) => [m.id, isCentralRow(m) ? CENTRAL_NAME : m.callName?.trim()]));
  const sessions = sessionInfo(db, [...new Set(groups.map((g) => g.sessionId))]);
  const agents = agentInfo(db, groups.flatMap((g) => (g.agentId ? [g.agentId] : [])));
  return groups.map((g) => {
    const s = sessions.get(g.sessionId);
    const a = g.agentId ? agents.get(g.agentId) : undefined;
    const task = g.agentId ? refs.get(g.agentId) : undefined;
    const cwd = s?.project_cwd;
    const callName = !g.agentId && g.managerId ? names.get(g.managerId) : undefined;
    return {
      kind: "work", id: `${g.key}:${g.day}`, at: g.at, firstAt: g.firstAt, day: g.day, sessionId: g.sessionId,
      ...(g.agentId ? { agentId: g.agentId } : {}), ...(g.managerId ? { managerId: g.managerId } : {}),
      who: g.agentId ? (a?.agent_type ?? "helper") : (s?.main_agent ?? (g.managerId ? "manager" : "main")), ...(callName ? { callName } : {}),
      title: text((g.agentId ? a?.description : s?.title) ?? ""), ...(task ? { task } : {}),
      project: cwd ? basename(privatePath(cwd)) : "", counts: g.counts, ...(g.failed ? { failed: g.failed } : {}), costUsd: g.costUsd,
    };
  });
}

const managerLookup = (sessions: readonly SpendSession[]) => {
  const by = new Map(sessions.map((s) => [s.id, s]));
  return (id: string, at: string) => {
    const s = by.get(id);
    return s && (!s.until || at <= s.until) ? s.manager : undefined;
  };
};

async function list(db: Database, url: URL, deps: WorkDeps): Promise<Response> {
  const before = cursorOf(url.searchParams.get("before"));
  if (before === null) return fail(STATUS.badRequest, "before must be the next value of the previous page");
  const limit = Number(url.searchParams.get("limit") ?? WORK_PAGE);
  if (!Number.isInteger(limit) || limit < 1 || limit > WORK_PAGE) return fail(STATUS.badRequest, `limit must be 1 to ${WORK_PAGE}`);

  const older = (item: { at: string; id: string }) => !before || order(before, item) < 0;
  const managerOf = managerLookup(deps.sessions());
  const groups: (WorkGroup & { id: string })[] = [];
  // Day by day, newest first, until one row more than the page is known.
  for (let upper = before ? dayWindow(dayOf(before.at))[1] : undefined; groups.length <= limit; ) {
    const newest = newestRequest(db, upper);
    if (!newest) break;
    const day = dayOf(newest);
    for (const g of workGroups(db, day, managerOf)) {
      const row = { ...g, id: `${g.key}:${day}` };
      if (older(row)) groups.push(row);
    }
    upper = dayWindow(day)[0];
  }
  const logged = deps.log().filter(older);
  const page = [...groups, ...logged].sort(order).slice(0, limit);
  const shownGroups = page.filter((i): i is WorkGroup & { id: string } => "key" in i);
  const refs = shownGroups.some((g) => g.agentId) ? await taskRefs(deps.call) : new Map<string, string>();
  const described = new Map(describe(db, shownGroups, refs, deps.managers()).map((i) => [i.id, i]));
  const items = page.map((i): WorkItem => ("key" in i ? described.get(i.id)! : i));
  const last = page.at(-1);
  const body: WorkResponse = { items, ...(groups.length + logged.length > limit && last ? { next: `${last.at}|${last.id}` } : {}) };
  return Response.json(isPrivacy() ? maskDeep(body) : body);
}

/** A stored detail at the level the owner has now, so lowering `logDetail` also hides what was kept before. */
function detailOf(raw: string | null | undefined, level: LogDetail): Pick<WorkStep, "target" | "command"> {
  if (!raw || level === "off") return {};
  let d: AuditDetail | null;
  try {
    d = JSON.parse(raw) as AuditDetail | null;
  } catch {
    return {}; // a damaged row still shows as a step, just without its detail
  }
  const target = typeof d?.target === "string" ? (level === "full" ? d.target : basename(d.target)) : undefined;
  const command = level === "full" && typeof d?.command === "string" ? d.command : undefined;
  return { ...(target ? { target: maskPaths(redactSecrets(target)) } : {}), ...(command ? { command: maskPaths(redactSecrets(command)) } : {}) };
}

function stepOf(c: CallRow, level: LogDetail): WorkStep {
  const detail = detailOf(c.detail, level);
  return { id: c.tool_use_id, at: c.ts, tool: c.name, ...(c.subagent_type ? { target: c.subagent_type } : {}), ...detail, ...(c.failed ? { failed: true } : {}) };
}

function steps(db: Database, url: URL, deps: WorkDeps): Response {
  const q = url.searchParams;
  const session = q.get("session") ?? "";
  const agent = q.get("agent");
  const day = q.get("day") ?? "";
  if (!session || session.length > MAX_ID) return fail(STATUS.badRequest, "invalid session");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return fail(STATUS.badRequest, "day must be YYYY-MM-DD");
  const before = cursorOf(q.get("before"));
  if (before === null) return fail(STATUS.badRequest, "before must be the next value of the previous page");
  // A manager's row covers every session it had that day; a helper belongs to one.
  const all = agent ? [] : deps.sessions();
  const manager = all.find((s) => s.id === session)?.manager;
  const sessionIds = manager ? all.filter((s) => s.manager === manager).map((s) => s.id) : [session];
  const rows = stepRows(db, { sessionIds, agentId: agent || null, day, before: before && { ts: before.at, id: before.id }, limit: STEPS_PAGE + 1 });
  const level = deps.level();
  const shown = rows.slice(0, STEPS_PAGE);
  const last = shown.at(-1);
  return Response.json({ steps: shown.map((c) => stepOf(c, level)), ...(rows.length > STEPS_PAGE && last ? { next: `${last.ts}|${last.tool_use_id}` } : {}) } satisfies WorkStepsResponse);
}

/** The module, with the host, the managers, the log and the detail level injectable for tests. */
export function makeWorkModule(over: Partial<WorkDeps> = {}): ApiModule {
  const deps = { ...DEFAULTS, ...over };
  return {
    matches: (p) => clean(p) === WORK_PATH || clean(p) === WORK_STEPS_PATH,
    isWrite: () => false,
    async read(db, url) {
      try {
        return clean(url.pathname) === WORK_STEPS_PATH ? steps(db, url, deps) : await list(db, url, deps);
      } catch (err) {
        return errorResponse(err, `GET ${clean(url.pathname)}`);
      }
    },
    write: async () => fail(STATUS.notFound, "The work record is read-only."),
  };
}

export const workModule: ApiModule = makeWorkModule();
