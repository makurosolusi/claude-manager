import { SELF_WORK_MAX_IDS } from "./selfwork.limits.ts";
import { selfWorkBySession } from "../db/selfwork.repository.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS } from "./policy.api.ts";

// GET /api/managers/self-work?ids=a,b: own tool-call counts per manager or session id (read-only, one grouped query).

export const SELF_WORK_PATH = "/api/managers/self-work";
export { SELF_WORK_MAX_IDS };
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const selfWorkModule: ApiModule = {
  matches: (p) => p.replace(/\/+$/, "") === SELF_WORK_PATH,
  isWrite: () => false,
  read: (db, url) => {
    const ids = [...new Set((url.searchParams.get("ids") ?? "").split(",").filter(Boolean))];
    if (ids.length > SELF_WORK_MAX_IDS) return fail(STATUS.badRequest, `ids: at most ${SELF_WORK_MAX_IDS} ids per request`);
    const bad = ids.find((i) => !ID.test(i));
    if (bad !== undefined) return fail(STATUS.badRequest, "ids: expected a comma-separated list of session ids (letters, digits, - and _)");
    return Response.json(selfWorkBySession(db, ids));
  },
  write: async () => fail(STATUS.notFound, "Self-work is read-only."),
};
