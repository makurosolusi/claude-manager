import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { actedBy } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/central (T-854): the owner opens Central. Proxies the host verb `central.ensure {by}`, which finds the Central record
// or starts it, and answers that ManagerRecord. Owner only: an agent caller (MCP, `claude-manager app`) gets 403.

export const CENTRAL_PATH = "/api/central";
const FORBIDDEN = 403;
export const AGENT_REFUSED = "Only the owner opens Central, from the Workspace sidebar.";

/** The one verb this route sends; injectable so tests need no socket. */
export type CentralEnsure = { verb: "central.ensure"; args: { by: string } };
export type CentralHostCaller = (req: CentralEnsure) => Promise<unknown>;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });

/** The module, with the host caller injectable for tests. */
export function makeCentralModule(call: CentralHostCaller): ApiModule {
  return {
    matches: (p) => clean(p) === CENTRAL_PATH,
    isWrite: (method, p) => method === "POST" && clean(p) === CENTRAL_PATH,
    read: () => undefined,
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

// The verb is typed in host.types.ts by the host track (T-854 Track A); until then the shape is cast, as the plan's Interfaces fix it.
export const centralModule: ApiModule = makeCentralModule((req) => hostCall(req as unknown as HostCall));
