import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { actedBy } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { hostErrorResponse } from "./managers.service.ts";
import { maskDeep } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// /api/central, owner only: an agent caller (MCP, `claude-manager app`) gets 403.
//   POST (T-854)  the owner opens Central: `central.ensure {by}` finds the Central record or starts it, and answers that ManagerRecord.
//   GET  (#490)   CentralOverview with the handed-out work: `central.overview {}`, no model call.

export const CENTRAL_PATH = "/api/central";
const FORBIDDEN = 403;
export const AGENT_REFUSED = "Only the owner opens Central, from the Workspace sidebar.";

/** The verbs this route sends; the caller is injectable so tests need no socket. */
export type CentralRequest = { verb: "central.ensure"; args: { by: string } } | { verb: "central.overview"; args: Record<string, never> };
export type CentralHostCaller = (req: CentralRequest) => Promise<unknown>;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });

/** The module, with the host caller injectable for tests. */
export function makeCentralModule(call: CentralHostCaller): ApiModule {
  return {
    matches: (p) => clean(p) === CENTRAL_PATH,
    isWrite: (method, p) => method === "POST" && clean(p) === CENTRAL_PATH,
    async read(_db, _url, req) {
      if (req && callerOfRequest(req)?.agent) return fail(FORBIDDEN, AGENT_REFUSED);
      return call({ verb: "central.overview", args: {} }).then((r) => Response.json(maskDeep(r)), (err: unknown) => hostErrorResponse(err, `GET ${CENTRAL_PATH}`));
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: req.method === "POST" && clean(pathname) === CENTRAL_PATH });
      if (!checked.ok) return checked.res;
      if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, AGENT_REFUSED);
      try {
        return Response.json(await call({ verb: "central.ensure", args: { by: actedBy(req) } }));
      } catch (err) {
        if (err instanceof HostDownError) return hostDownResponse(err.message);
        if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
        throw err;
      }
    },
  };
}

export const centralModule: ApiModule = makeCentralModule((req) => hostCall(req));
