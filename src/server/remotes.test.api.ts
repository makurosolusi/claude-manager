import type { ApiModule } from "./api.routes.ts";

const NOT_IMPLEMENTED = 501;
const PATH = "/api/remotes/_test";
const stub = () => Response.json({ error: "The ssh test is not available yet", code: "not-implemented" }, { status: NOT_IMPLEMENTED });

/** Stub of POST /api/remotes/_test (the ssh connection test): answers 501 until G2 fills it in. */
export const remotesTestModule: ApiModule = {
  matches: (p) => p === PATH || p === `${PATH}/`,
  isWrite: (method) => method !== "GET",
  read: stub,
  write: async () => stub(),
};
