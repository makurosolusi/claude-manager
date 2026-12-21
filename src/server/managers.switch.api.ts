import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { crossProjectResponse, listVia } from "../host/central.guard.ts";
import { callerOfRequest, requestInfo } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { deviceOf } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/managers/:id/division { division }: proxies the host verb `switch` (the manager restarts as that division's
// manager after its current turn). Sits before the managers module, whose /api/managers/* prefix would swallow it.

const ROUTE = /^\/api\/managers\/([^/]+)\/division$/;
const LOOPBACK = "loopback";
const BAD_REQUEST = 400;

/** Sends one verb to the host; injectable so tests need no socket. */
export type SwitchHostCaller = (req: HostCall) => Promise<unknown>;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (error: string) => Response.json({ error }, { status: BAD_REQUEST });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const actedBy = (req: Request) => (requestInfo(req).loopback ? LOOPBACK : (deviceOf(req)?.id ?? "unknown"));

/** The module, with the host caller injectable for tests. */
export function makeSwitchModule(call: SwitchHostCaller): ApiModule {
  return {
    matches: (p) => ROUTE.test(clean(p)),
    isWrite: (method, p) => method === "POST" && ROUTE.test(clean(p)),
    read: () => undefined,
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: ROUTE.test(clean(pathname)) });
      if (!checked.ok) return checked.res;
      const managerId = ROUTE.exec(clean(pathname))![1]!;
      if (!isSafeSessionId(managerId)) return fail("invalid manager id");
      const division = isObject(checked.body) ? checked.body.division : undefined;
      if (typeof division !== "string" || !division.trim()) return fail("division: expected a non-empty string");
      try {
        const refused = await crossProjectResponse(callerOfRequest(req), { managerId }, listVia(call)); // T-854
        if (refused) return refused;
        return Response.json(await call({ verb: "switch", args: { managerId, division, by: actedBy(req) } }));
      } catch (err) {
        if (err instanceof HostDownError) return hostDownResponse(err.message);
        if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
        throw err;
      }
    },
  };
}

export const switchModule: ApiModule = makeSwitchModule((req) => hostCall(req));
