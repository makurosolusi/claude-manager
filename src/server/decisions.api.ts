import { DECISIONS, DEFAULT_LIMIT, decisionProjects, MAX_LIMIT, readDecisions, type Decision, type DecisionPage } from "../policy/decisions.log.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS } from "./policy.api.ts";
import { isPrivacy, privatePath } from "./privacy.state.ts";

// GET /api/decisions: the managers' decision log for the owner, newest first, read-only (the log has no write route).
// ?project=&manager=&decision=&limit=&before= ; `before` is the `next` cursor of the previous page.

export const DECISIONS_PATH = "/api/decisions";
export const DECISION_PROJECTS_PATH = "/api/decisions/projects";
export type DecisionsResponse = DecisionPage;
export interface DecisionProjectsResponse { projects: string[] }
const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const int = (v: string | null) => (v === null || v === "" ? undefined : /^\d+$/.test(v) ? Number(v) : NaN);

/** The page for `url`'s query, or a 400 naming the bad parameter. */
export function routeDecisions(url: URL, path?: string): Response {
  const q = url.searchParams;
  const decision = q.get("decision") || undefined;
  if (decision && !DECISIONS.includes(decision as Decision)) return fail(STATUS.badRequest, `decision must be one of: ${DECISIONS.join(", ")}`);
  const limit = int(q.get("limit")) ?? DEFAULT_LIMIT;
  if (Number.isNaN(limit) || limit < 1 || limit > MAX_LIMIT) return fail(STATUS.badRequest, `limit must be 1 to ${MAX_LIMIT}`);
  const before = int(q.get("before"));
  if (Number.isNaN(before)) return fail(STATUS.badRequest, "before must be the next value of the previous page");
  try {
    const project = q.get("project") || undefined;
    // Privacy mode lists projects as `~/...`: the filter value comes back in that form.
    const real = project?.startsWith("~/") && process.env.HOME ? `${process.env.HOME}${project.slice(1)}` : project;
    const page = readDecisions({ project: real, manager: q.get("manager") || undefined, decision: decision as Decision | undefined, limit, before }, path);
    const items = isPrivacy() ? page.items.map((d) => ({ ...d, project: privatePath(d.project) })) : page.items;
    return Response.json({ ...page, items } satisfies DecisionsResponse);
  } catch (err) {
    return fail(STATUS.internal, `Could not read the decision log: ${(err as Error).message}`);
  }
}

/** GET /api/decisions/projects: every project in the log, for the filter list; privacy mode shows `~/...` and hides the rest. */
export function routeDecisionProjects(path?: string): Response {
  try {
    const all = decisionProjects(path);
    const projects = isPrivacy() ? [...new Set(all.map(privatePath))].filter((p) => p !== "[path]") : all;
    return Response.json({ projects } satisfies DecisionProjectsResponse);
  } catch (err) {
    return fail(STATUS.internal, `Could not read the decision log: ${(err as Error).message}`);
  }
}

export const decisionsModule: ApiModule = {
  matches: (p) => clean(p) === DECISIONS_PATH || clean(p) === DECISION_PROJECTS_PATH,
  isWrite: () => false,
  read: (_db, url) => (clean(url.pathname) === DECISION_PROJECTS_PATH ? routeDecisionProjects() : routeDecisions(url)),
  write: async () => fail(STATUS.notFound, "The decision log is read-only."),
};
