import { isSafeSessionId } from "../managers/transcript.read.ts";
import { listRecords } from "../verify/verify.store.ts";
import type { ReportRecord } from "../verify/verify.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { checkRead } from "./write.guard.ts";

// GET /api/managers/:id/checked: which reports of a manager's helpers were checked, from the records of src/verify. Only numbers and ids:
// no words of a report. Before the managers module, whose /api/managers/* prefix would swallow it.

const ROUTE = /^\/api\/managers\/([^/]+)\/checked$/;
const BAD_REQUEST = 400;

export interface CheckedReport { agentId: string; /** Tests that passed in the helper's own run, as recorded. */ tests?: number }

/** The manager looked at the change, ran a check or had it reviewed. Its word alone (`manager-ok`), or a label that says "not checked", is none. */
const LOOKED = new Set(["diff", "check", "review"]);

const backed = (r: ReportRecord): boolean => r.need === "none" && r.checks.length > 0 && r.checks.every((c) => c.verdict === "verified");

/** Checked: every claim is backed by the helper's recorded run and nothing more was asked for, or the manager looked itself; and nothing recorded speaks against it. */
export function checkedReports(records: readonly ReportRecord[]): CheckedReport[] {
  return records.filter((r) => r.checks.every((c) => c.verdict !== "contradicted") && (backed(r) || (!!r.resolved && LOOKED.has(r.resolved.how))))
    .map((r) => {
      const tests = r.checks.find((c) => c.claim.kind === "tests" && c.verdict === "verified")?.evidence?.tests?.pass;
      return { agentId: r.agentId, ...(tests ? { tests } : {}) };
    });
}

const clean = (p: string) => p.replace(/\/+$/, "") || "/";

export const checkedModule: ApiModule = {
  matches: (p) => ROUTE.test(clean(p)),
  isWrite: () => false,
  read(_db, url, req, session) {
    const denied = checkRead(req, session);
    if (denied) return denied;
    const id = ROUTE.exec(clean(url.pathname))?.[1] ?? "";
    if (!isSafeSessionId(id)) return Response.json({ error: "invalid manager id" }, { status: BAD_REQUEST });
    return Response.json({ reports: checkedReports(listRecords(id)) });
  },
  write: async () => Response.json({ error: "not found" }, { status: 404 }),
};
