import type { ApiModule } from "./api.routes.ts";

const NOT_IMPLEMENTED = 501;
const ROUTE = /^\/api\/remotes\/(?:_ports\/[^/]+|[^/]+\/forwards(?:\/[^/]+)?)\/?$/;
const stub = () => Response.json({ error: "Forwards are not available yet", code: "not-implemented" }, { status: NOT_IMPLEMENTED });

/** Stub of the forwards API (/api/remotes/:name/forwards[/:local], /api/remotes/_ports/:port): answers 501 until G2 fills it in. */
export const remotesForwardsModule: ApiModule = {
  matches: (p) => ROUTE.test(p),
  isWrite: (method) => method !== "GET",
  read: stub,
  write: async () => stub(),
};
