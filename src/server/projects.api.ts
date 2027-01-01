import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { applyConfig, assertEtag, configEtag } from "../config/config.apply.ts";
import { configPath, loadConfig, loadConfigSync } from "../config/config.store.ts";
import { type HiddenMode, projectsPage } from "../db/dashboard.repository.ts";
import { firstRequestTs, projectAgents, projectCosts, projectSparks, SPARK_MAX_DAYS } from "../db/projects.insight.repository.ts";
import { spendGroups } from "../db/spend.source.ts";
import { prevFilter } from "../db/stats.repository.ts";
import { readText } from "../install/install.target.ts";
import { hiddenBuild, type HiddenListResponse, invalidHidden, MAX_HIDDEN_PROJECTS } from "../projects/projects.hidden.ts";
import { filter, pageQuery } from "./dashboard.params.ts";
import type { ProjectInsightsResponse, ProjectsResponse } from "./dashboard.types.ts";
import { enumParam, HttpError } from "./filter.params.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { pathOfId, privatePath } from "./privacy.state.ts";
import { withProjectPaths } from "./project.env.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

const HIDDEN_PATH = "/api/projects/hidden";
const HIDDEN_MODES = ["exclude", "only", "include"] as const satisfies readonly HiddenMode[];
const BODY_KEYS = ["add", "remove"];
const DAY_MS = 86_400_000;

/** True for /api/projects/hidden. */
export const isProjectsPath = (pathname: string) => trim(pathname) === HIDDEN_PATH;

/** True for PUT /api/projects/hidden. */
export const isProjectsWriteRoute = (method: string, pathname: string) => method === "PUT" && isProjectsPath(pathname);

/** The configured hidden list; a broken config.json is the server's fault (500), not the request's. */
function configuredHidden(): string[] {
  try {
    return loadConfigSync().hiddenProjects ?? [];
  } catch (err) {
    if (err instanceof CliError) throw new HttpError(STATUS.internal, err.message);
    throw err;
  }
}

/** GET /api/projects: usage rows with a `hidden` flag, filtered by `?hidden=exclude|only|include` (default exclude). */
export function projectsResponse(db: Database, url: URL): ProjectsResponse {
  const mode = enumParam(url, "hidden", HIDDEN_MODES, "exclude");
  const { hidden_count, ...page } = projectsPage(db, filter(url), pageQuery(url), configuredHidden(), mode);
  return { ...withProjectPaths(page), hidden_count };
}

/** GET /api/projects/insights (same query as /api/projects): sparklines, agents and previous-window cost of the listed projects; the window is read once. */
export function projectInsightsResponse(db: Database, url: URL, now = Date.now()): ProjectInsightsResponse {
  const mode = enumParam(url, "hidden", HIDDEN_MODES, "exclude");
  const f = filter(url);
  const groups = spendGroups(db, f);
  const keys = projectsPage(db, f, pageQuery(url), configuredHidden(), mode, groups).items.map((r) => r.project);
  // All time has no natural start: the sparkline begins at the oldest request, at most SPARK_MAX_DAYS back.
  const floor = new Date(now - SPARK_MAX_DAYS * DAY_MS).toISOString();
  const allTime = Date.parse(f.since) <= 0;
  const first = allTime ? firstRequestTs(db, { ...f, since: floor }, groups) : f.since;
  const sparkSince = first ?? new Date(now).toISOString();
  const sparks = projectSparks(db, { ...f, since: sparkSince }, keys, sparkSince, new Date(now).toISOString(), groups);
  const agents = projectAgents(db, f, keys, groups);
  const prev = prevFilter(f, now);
  const prevCost = prev ? projectCosts(db, prev, keys) : null;
  return {
    spark_since: sparkSince,
    items: keys.map((k) => ({ project: privatePath(k), spark: sparks.get(k) ?? [], agents: agents.get(k) ?? [], prev_cost_usd: prevCost ? prevCost.get(k) ?? 0 : null })),
  };
}

/** GET /api/projects/hidden: fresh list and etag; works in read-only mode. */
export async function routeProjectsRead(_db: Database, url: URL): Promise<Response> {
  try {
    const [config, text] = await Promise.all([loadConfig(), readText(configPath())]);
    return Response.json({ hidden: (config.hiddenProjects ?? []).map(privatePath), etag: configEtag(text), invalid: invalidHidden(text) } satisfies HiddenListResponse);
  } catch (err) {
    return errorResponse(err, `GET ${trim(url.pathname)}`);
  }
}

function pathList(body: Record<string, unknown>, key: string): string[] {
  const value = body[key] ?? [];
  if (!Array.isArray(value) || value.length > MAX_HIDDEN_PROJECTS) throw new CliError(`${key}: expected an array of at most ${MAX_HIDDEN_PROJECTS} paths`);
  return value.map((v) => (typeof v === "string" ? pathOfId(v) : v)) as string[]; // entries are validated by normalizeHiddenPath inside hiddenBuild
}

/** Body `{ add?, remove? }` → the shared config transform; unknown keys and non-arrays are 400. `ignored` = entries config.json already dropped as invalid: naming them in `remove` ("Clean up") is accepted. */
function bodyBuild(body: unknown, ignored: readonly string[]) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CliError("body must be a JSON object");
  const unknown = Object.keys(body).find((k) => !BODY_KEYS.includes(k));
  if (unknown) throw new CliError(`unknown field "${unknown}"`);
  const rec = body as Record<string, unknown>;
  return hiddenBuild(pathList(rec, "add"), pathList(rec, "remove").filter((p) => !ignored.includes(p)));
}

/** PUT /api/projects/hidden (Host check already done): write guard, If-Match, validate, then write under the config lock. */
export async function routeProjectsWrite(req: Request, _db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isProjectsWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const ifMatch = req.headers.get("if-match");
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
  try {
    await assertEtag(ifMatch); // 412 before body validation (400); applyConfig re-checks under the lock
    const invalid = invalidHidden(await readText(configPath()));
    const build = bodyBuild(checked.body, invalid);
    // Dropped entries are only gone from disk once config.json is rewritten, so any PUT writes while some remain (that is what "Clean up" relies on).
    const { config, etag } = await applyConfig(build, { expectedEtag: ifMatch, skipUnchanged: invalid.length === 0 });
    return Response.json({ hidden: (config.hiddenProjects ?? []).map(privatePath), etag, invalid: [] } satisfies HiddenListResponse);
  } catch (err) {
    return errorResponse(err, `PUT ${HIDDEN_PATH}`);
  }
}
