import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import type { ApiModule } from "./api.routes.ts";
import { actedBy } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { isPrivacy, maskDeep } from "./privacy.state.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// A manager's background shells over the host: GET /api/managers/:id/shells (the list), GET .../shells/:taskId/tail (the
// masked end of the output, at most 16 KB), POST .../shells/:taskId/stop and .../dismiss (the owner's click only; an agent's write to this
// path asks the owner, policy.three API_RE). In privacy mode every path in a reply is masked. Sits before the managers module.

const ROUTE = /^\/api\/managers\/([^/]+)\/shells(?:\/([^/]+)\/(tail|stop|dismiss))?$/;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const TASK_ID = /^[\w-]{1,64}$/;

/** Sends one verb to the host; injectable so tests need no socket. */
export type ShellsHostCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
export const defaultShellsCall: ShellsHostCaller = (req) => hostCall(req as HostCall);

/** The two POST actions: Stop (ends the command) and Dismiss (removes its row). */
const isAct = (action: string | undefined) => action === "stop" || action === "dismiss";
const clean =(p: string) => p.replace(/\/+$/, "") || "/";
const fail = (error: string, status = BAD_REQUEST) => Response.json({ error }, { status });

/** Host errors as HTTP: its own status passes through, host down is 503 + start-host. Anything else is a bug and rethrows. */
function hostFailure(err: unknown): Response {
  if (err instanceof HostDownError) return hostDownResponse(err.message);
  if (err instanceof HostCallError) return fail(err.message, err.status);
  throw err;
}

/** The module, with the host caller injectable for tests. */
export function makeShellsModule(call: ShellsHostCaller): ApiModule {
  const parse = (pathname: string) => {
    const m = ROUTE.exec(clean(pathname));
    return m ? { managerId: m[1]!, taskId: m[2], action: m[3] } : null;
  };
  const send = (verb: string, args: unknown) => call({ verb, args }).then((r) => Response.json(isPrivacy() ? maskDeep(r) : r), hostFailure);
  const bad = (r: { managerId: string; taskId?: string }) =>
    !isSafeSessionId(r.managerId) ? fail("invalid manager id") : r.taskId !== undefined && !TASK_ID.test(r.taskId) ? fail("invalid shell id") : null;
  return {
    matches: (p) => parse(p) !== null,
    isWrite: (method, p) => method === "POST" && isAct(parse(p)?.action),
    read(_db, url, req, session) {
      const denied = checkRead(req, session);
      if (denied) return denied;
      const r = parse(url.pathname)!;
      if (isAct(r.action)) return fail("not found", NOT_FOUND);
      const invalid = bad(r);
      if (invalid) return invalid;
      return r.action === "tail" ? send("shells.tail", { managerId: r.managerId, taskId: r.taskId }) : send("shells.list", { managerId: r.managerId });
    },
    async write(req, _db, pathname, session, port) {
      const r = parse(pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isAct(r?.action) });
      if (!checked.ok) return checked.res;
      const invalid = r && bad(r);
      if (!r || invalid) return invalid ?? fail("not found", NOT_FOUND);
      return send(r.action === "dismiss" ? "shells.dismiss" : "shells.stop", { managerId: r.managerId, taskId: r.taskId, by: `owner:${actedBy(req)}` });
    },
  };
}

export const shellsApiModule: ApiModule = makeShellsModule(defaultShellsCall);
