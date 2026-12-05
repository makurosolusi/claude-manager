import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { applyConfig, assertEtag, configEtag } from "../config/config.apply.ts";
import { configPath, loadConfig, loadConfigSync } from "../config/config.store.ts";
import { type HiddenMode, projectsPage } from "../db/dashboard.repository.ts";
import { firstRequestTs, projectAgents, projectSparks } from "../db/projects.insight.repository.ts";
import { prevFilter, totals } from "../db/stats.repository.ts";
import { readText } from "../install/install.target.ts";
import { hiddenBuild, type HiddenListResponse, invalidHidden, MAX_HIDDEN_PROJECTS } from "../projects/projects.hidden.ts";
import { filter, pageQuery } from "./dashboard.params.ts";
import type { ProjectsResponse } from "./dashboard.types.ts";
import { enumParam, HttpError } from "./filter.params.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { pathOfId, privatePath } from "./privacy.state.ts";
import { withProjectPaths } from "./project.env.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

const HIDDEN_PATH = "/api/projects/hidden";
const HIDDEN_MODES = ["exclude", "only", "include"] as const satisfies readonly HiddenMode[];
const BODY_KEYS = ["add", "remove"];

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
export function projectsResponse(db: Database, url: URL, now = Date.now()): ProjectsResponse {
  const mode = enumParam(url, "hidden", HIDDEN_MODES, "exclude");
  const f = filter(url);
  const { hidden_count, ...page } = projectsPage(db, f, pageQuery(url), configuredHidden(), mode);
  // All time has no natural start: the sparkline begins at the oldest request instead of 1970.
  const sparkSince = Date.parse(f.since) > 0 ? f.since : firstRequestTs(db, f) ?? new Date(now).toISOString();
  const keys = page.items.map((r) => r.project);
  const sparks = projectSparks(db, f, keys, sparkSince, new Date(now).toISOString());
  const agents = projectAgents(db, f, keys);
  const items = page.items.map((r) => ({ ...r, spark: sparks.get(r.project) ?? [], agents: agents.get(r.project) ?? [] }));
  const prev = prevFilter(f, now);
  const period = { cost_usd: totals(db, f).cost_usd, prev_cost_usd: prev && totals(db, prev).cost_usd };
  return { ...withProjectPaths({ ...page, items }), hidden_count, spark_since: sparkSince, period };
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
