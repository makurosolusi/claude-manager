import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { crossProjectResponse, listVia } from "../host/central.guard.ts";
import { callerOfRequest, requestInfo } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { deviceOf } from "./devices.store.ts";
import { hostDownResponse } from "./host.down.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/managers/:id/mode { mode: "chat" | "terminal", force?: boolean } (v0.6.2): proxies the host verb `mode`. Sits before the
// managers module, whose /api/managers/* prefix would swallow it (managers.api.ts is at its line limit).

const ROUTE = /^\/api\/managers\/([^/]+)\/mode$/;
const MODES = ["chat", "terminal"];
const LOOPBACK = "loopback";
const BAD_REQUEST = 400;

/** Sends one verb to the host; injectable so tests need no socket. */
export type ModeHostCaller = (req: HostCall) => Promise<unknown>;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (error: string) => Response.json({ error }, { status: BAD_REQUEST });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Who acts, same as workers and approvals: the paired device id, or "loopback". */
const actedBy = (req: Request) => (requestInfo(req).loopback ? LOOPBACK : (deviceOf(req)?.id ?? "unknown"));

/** The module, with the host caller injectable for tests. */
export function makeModeModule(call: ModeHostCaller): ApiModule {
  return {
    matches: (p) => ROUTE.test(clean(p)),
    isWrite: (method, p) => method === "POST" && ROUTE.test(clean(p)),
    read: () => undefined,
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: ROUTE.test(clean(pathname)) });
      if (!checked.ok) return checked.res;
      const managerId = ROUTE.exec(clean(pathname))![1]!;
      if (!isSafeSessionId(managerId)) return fail("invalid manager id");
      const mode = isObject(checked.body) ? checked.body.mode : undefined;
      if (typeof mode !== "string" || !MODES.includes(mode)) return fail(`mode: use one of ${MODES.join(", ")}`);
      const force = (checked.body as Record<string, unknown>).force;
      if (force !== undefined && typeof force !== "boolean") return fail("force: expected a boolean");
      try {
        const refused = await crossProjectResponse(callerOfRequest(req), { managerId }, listVia(call)); // T-854
        if (refused) return refused;
        // A host 409 (switching would lose live work) passes through below so the UI can offer "Switch anyway" (force: true).
        return Response.json(await call({ verb: "mode", args: { managerId, mode: mode as "chat" | "terminal", by: actedBy(req), ...(force ? { force } : {}) } }));
      } catch (err) {
        if (err instanceof HostDownError) return hostDownResponse(err.message);
        if (err instanceof HostCallError) return Response.json({ error: err.message }, { status: err.status });
        throw err;
      }
    },
  };
}

export const modeModule: ApiModule = makeModeModule((req) => hostCall(req));
