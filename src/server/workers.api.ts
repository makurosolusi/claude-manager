import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { join, resolve, sep } from "node:path";
import { claudeDir } from "../app.paths.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { readSubagent } from "../managers/subagent.read.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { crossProjectResponse, listVia } from "../host/central.guard.ts";
import { callerOfRequest, requestInfo } from "./access.guard.ts";
import { refuseAgent } from "./terminal.api.ts";
import type { ApiModule } from "./api.routes.ts";
import { deviceOf } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { checkWrite } from "./write.guard.ts";

// Manager-controlled workers (v0.6.1): list, and stop/pause/resume one or all, all through the host (it owns the
// worker processes). This module sits before the managers module, whose /api/managers/* prefix would swallow these.

const LIST_ROUTE = /^\/api\/managers\/([^/]+)\/workers$/;
const ACTION_ROUTE = /^\/api\/managers\/([^/]+)\/workers\/([^/]+)\/(stop|pause|resume)$/;
const STOP_ALL_ROUTE = /^\/api\/managers\/([^/]+)\/workers\/stop-all$/;
const LOG_ROUTE = /^\/api\/managers\/([^/]+)\/workers\/([^/]+)\/log$/;
/** A worker task id as the host mints it: letters, digits, `_` and `-`, capped. */
export const TASK_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const LOOPBACK = "loopback";
const BAD_REQUEST = 400;

/** Sends one verb to the host; injectable so tests need no socket. */
export type WorkersHostCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
export const defaultWorkersCall: WorkersHostCaller = (req) => hostCall(req as HostCall);

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (error: string) => Response.json({ error }, { status: BAD_REQUEST });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Host errors as HTTP: the host's own status passes through, host down is 503 + start-host. Anything else is a bug and rethrows. */
function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

const isWritePath =(p: string) => ACTION_ROUTE.test(clean(p)) || STOP_ALL_ROUTE.test(clean(p));

/** Who acts, same as approvals: the paired device id, or "loopback". */
const actedBy = (req: Request) => (requestInfo(req).loopback ? LOOPBACK : (deviceOf(req)?.id ?? "unknown"));

/** The host `workers.control` args for a validated write, or a 400 Response. */
function plan(pathname: string, body: unknown, by: string): Record<string, unknown> | Response {
  const path = clean(pathname);
  const b = isObject(body) ? body : {};
  if (b.force !== undefined && typeof b.force !== "boolean") return fail("force: expected a boolean");
  const force = b.force === true ? { force: true } : {};
  const all = STOP_ALL_ROUTE.exec(path);
  if (all) {
    if (!isSafeSessionId(all[1])) return fail("invalid manager id");
    if (b.confirm !== true) return fail("confirm: stopping every worker requires confirm: true");
    return { managerId: all[1]!, all: true, action: "stop", ...force, by };
  }
  const act = ACTION_ROUTE.exec(path)!;
  if (!isSafeSessionId(act[1])) return fail("invalid manager id");
  if (!TASK_ID_RE.test(act[2]!)) return fail("invalid task id");
  return { managerId: act[1]!, taskId: act[2]!, action: act[3]!, ...force, by };
}

/**
 * One worker's live log (`readSubagent`) from the transcript path the host lists for it; `{ log: null }` before it has one.
 * Only a `.jsonl` under Claude's projects dir is read, whatever the host answered.
 */
async function workerLog(call: WorkersHostCaller, managerId: string, taskId: string): Promise<Response> {
  if (!isSafeSessionId(managerId)) return fail("invalid manager id");
  if (!TASK_ID_RE.test(taskId)) return fail("invalid task id");
  let workers: WorkerView[];
  try {
    ({ workers } = (await call({ verb: "workers.list", args: { managerId } })) as { workers: WorkerView[] });
  } catch (err) {
    return hostFailure(err);
  }
  const w = workers.find((x) => x.taskId === taskId || x.agentId === taskId || x.toolUseId === taskId);
  if (!w) return Response.json({ error: `worker ${taskId} not found` }, { status: 404 });
  const path = w.transcriptPath;
  if (!path || !path.endsWith(".jsonl") || !resolve(path).startsWith(join(claudeDir(), "projects") + sep)) return Response.json({ log: null });
  try {
    return Response.json({ log: readSubagent(path) });
  } catch (err) {
    throw new Error(`worker ${taskId} of manager ${managerId}: ${(err as Error).message}`, { cause: err });
  }
}

/** The module, with the host caller injectable for tests. */
export function makeWorkersModule(call: WorkersHostCaller): ApiModule {
  return {
    matches: (p) => LIST_ROUTE.test(clean(p)) || LOG_ROUTE.test(clean(p)) || isWritePath(p),
    isWrite: (method, p) => method === "POST" && isWritePath(p),
    read(_db, url, req) {
      const log = LOG_ROUTE.exec(clean(url.pathname));
      if (log) return refuseAgent(req) ?? workerLog(call, log[1]!, log[2]!);
      const m = LIST_ROUTE.exec(clean(url.pathname));
      if (!m) return undefined;
      if (!isSafeSessionId(m[1])) return fail("invalid manager id");
      return call({ verb: "workers.list", args: { managerId: m[1] } }).then((r) => Response.json(r), hostFailure);
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(pathname) });
      if (!checked.ok) return checked.res;
      const args = plan(pathname, checked.body, actedBy(req));
      if (args instanceof Response) return args;
      try {
        const refused = await crossProjectResponse(callerOfRequest(req), { managerId: String(args.managerId) }, listVia(call)); // T-854
        if (refused) return refused;
        return Response.json(await call({ verb: "workers.control", args }));
      } catch (err) {
        return hostFailure(err);
      }
    },
  };
}

export const workersModule: ApiModule = makeWorkersModule(defaultWorkersCall);
