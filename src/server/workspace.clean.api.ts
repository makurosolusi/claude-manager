import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { cleanKnownProjects } from "../projects/projects.clean.run.ts";
import { cleanSummary, type CleanResult } from "../projects/projects.clean.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { checkWrite } from "./write.guard.ts";

// POST /api/workspace/projects/clean {dryRun?}: the sidebar's "Clean up now". Owner only; the same cleanup the host runs daily.

export const CLEAN_PATH = "/api/workspace/projects/clean";
const FORBIDDEN = 403;
const clean = (p: string) => p.replace(/\/+$/, "") || "/";

/** Body of the answer: what happened and the one-line summary the sidebar shows. */
export type CleanView = CleanResult & { summary: string };

export const cleanModule: ApiModule = {
  matches: (p) => clean(p) === CLEAN_PATH,
  isWrite: (method, p) => method === "POST" && clean(p) === CLEAN_PATH,
  read: () => undefined,
  write: async (req, _db, pathname, session, port) => {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: req.method === "POST" && clean(pathname) === CLEAN_PATH });
    if (!checked.ok) return checked.res;
    if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, "Only the owner cleans up projects; an agent may not");
    try {
      const r = await cleanKnownProjects({ dryRun: (checked.body as { dryRun?: unknown } | null)?.dryRun === true });
      return Response.json({ ...r, summary: cleanSummary(r) } satisfies CleanView);
    } catch (err) {
      return errorResponse(err, `POST ${CLEAN_PATH}`);
    }
  },
};
