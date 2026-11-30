import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { applyConfig, assertEtag, configEtag, type ConfigBuild } from "../config/config.apply.ts";
import { archivesEmpty, configPath, loadConfig, loadConfigSync } from "../config/config.store.ts";
import { archiveSessions, assertIdCount, forgetSessions, NotArchivedError, sessionIds, unarchiveSessions } from "../db/sessions.archive.repository.ts";
import { sessionFacets, sessionGroups, sessionsPage } from "../db/sessions.repository.ts";
import { withWriteLock } from "../ingest/ingest.lock.ts";
import { readText } from "../install/install.target.ts";
import { pageQuery, sessionFilter, sessionGroupBy, sessionQuery, wantsFacets } from "./dashboard.params.ts";
import type { ArchiveResult, SessionGroups, SessionSettingsResponse, SessionsResponse } from "./dashboard.types.ts";
import { HttpError } from "./filter.params.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { privatePath, privateSession } from "./privacy.state.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

const ARCHIVE_PATH = "/api/sessions/archive";
const FORGET_PATH = "/api/sessions/forget";
const SETTINGS_PATH = "/api/sessions/settings";
const WRITE_METHOD: Record<string, string> = { [ARCHIVE_PATH]: "PUT", [FORGET_PATH]: "POST", [SETTINGS_PATH]: "PATCH" };
const METHOD_NOT_ALLOWED = 405;

/** True for the session archive / forget / settings paths (the list and groups stay in dashboard.api.ts). */
export const isSessionsPath = (pathname: string) => Object.hasOwn(WRITE_METHOD, trim(pathname));

/** True for PUT archive, POST forget and PATCH settings. */
export const isSessionsWriteRoute = (method: string, pathname: string) => WRITE_METHOD[trim(pathname)] === method;

/** Effective `archiveEmptySessions`; a broken config.json is the server's fault (500), not the request's. */
function configuredArchiveEmpty(): boolean {
  try {
    return archivesEmpty(loadConfigSync());
  } catch (err) {
    if (err instanceof CliError) throw new HttpError(STATUS.internal, err.message);
    throw err;
  }
}

/** GET /api/sessions: filtered in SQL by `?archived=exclude|only|include` (default exclude), with the archived count. */
export function sessionsResponse(db: Database, url: URL, now = Date.now()): SessionsResponse {
  const f = sessionFilter(url, configuredArchiveEmpty());
  const q = sessionQuery(url);
  const found = sessionsPage(db, f, pageQuery(url), q, now);
  const page = { ...found, items: found.items.map(privateSession) };
  if (!wantsFacets(url)) return page;
  const facets = sessionFacets(db, f, q.q, now);
  return { ...page, facets: { ...facets, project: facets.project.map((p) => ({ ...p, value: privatePath(p.value) })) } };
}

/** GET /api/sessions/groups: same filters (archived included) as the list. */
export function sessionGroupsResponse(db: Database, url: URL, now = Date.now()): SessionGroups {
  const found = sessionGroups(db, sessionGroupBy(url), sessionFilter(url, configuredArchiveEmpty()), sessionQuery(url).q, now);
  return found.by === "project" ? { ...found, groups: found.groups.map((g) => ({ ...g, key: g.key.startsWith("/") ? privatePath(g.key) : g.key })) } : found;
}

/** GET /api/sessions/settings: the effective flag and the config etag for If-Match; works read-only. Archive and forget are write-only. */
export async function routeSessionsRead(_db: Database, url: URL): Promise<Response> {
  const path = trim(url.pathname);
  if (path !== SETTINGS_PATH) return fail(METHOD_NOT_ALLOWED, "method not allowed");
  try {
    const [config, text] = await Promise.all([loadConfig(), readText(configPath())]);
    return Response.json({ archiveEmptySessions: archivesEmpty(config), etag: configEtag(text) } satisfies SessionSettingsResponse);
  } catch (err) {
    return errorResponse(err, `GET ${path}`);
  }
}

function object(body: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CliError("body must be a JSON object");
  const unknown = Object.keys(body).find((k) => !keys.includes(k));
  if (unknown) throw new CliError(`unknown field "${unknown}"`);
  return body as Record<string, unknown>;
}

function archive(db: Database, body: unknown): ArchiveResult {
  const rec = object(body, ["archive", "unarchive"]);
  const add = sessionIds(rec.archive ?? [], "archive");
  const remove = sessionIds(rec.unarchive ?? [], "unarchive");
  assertIdCount(add.length + remove.length);
  return db.transaction(() => ({ archived: archiveSessions(db, add), unarchived: unarchiveSessions(db, remove) }))();
}

function forget(db: Database, body: unknown): Response {
  const rec = object(body, ["ids", "confirm"]);
  if (rec.confirm !== true) throw new CliError('confirm: must be true (forgetting deletes the sessions from claude-manager\'s database)');
  const ids = sessionIds(rec.ids, "ids");
  if (!ids.length) throw new CliError("ids: name at least one session");
  assertIdCount(ids.length);
  try {
    return Response.json({ forgotten: forgetSessions(db, ids, configuredArchiveEmpty()) });
  } catch (err) {
    if (err instanceof NotArchivedError) return Response.json({ error: err.message, ids: err.ids }, { status: STATUS.conflict });
    throw err;
  }
}

/** Config transform for PATCH /api/sessions/settings; an unchanged effective value returns the same object (no write). */
const archiveEmptyBuild = (value: boolean): ConfigBuild => (config) =>
  archivesEmpty(config) === value ? config : { ...config, archiveEmptySessions: value };

async function settings(req: Request, body: unknown): Promise<Response> {
  const ifMatch = req.headers.get("if-match");
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required");
  await assertEtag(ifMatch); // 412 before body validation (400); applyConfig re-checks under the lock
  const value = object(body, ["archiveEmptySessions"]).archiveEmptySessions;
  if (typeof value !== "boolean") throw new CliError("archiveEmptySessions: expected true or false");
  const { config, etag } = await applyConfig(archiveEmptyBuild(value), { expectedEtag: ifMatch, skipUnchanged: true });
  return Response.json({ archiveEmptySessions: archivesEmpty(config), etag } satisfies SessionSettingsResponse);
}

/** PUT archive, POST forget, PATCH settings (Host check already done): write guard first, then validate and write. */
export async function routeSessionsWrite(req: Request, db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isSessionsWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const path = trim(pathname);
  try {
    // Queued behind the background sync's open per-file transaction: a write never joins (and dies with) its rollback.
    return await withWriteLock(db, () => {
      if (path === ARCHIVE_PATH) return Response.json(archive(db, checked.body));
      if (path === FORGET_PATH) return forget(db, checked.body);
      return settings(req, checked.body);
    });
  } catch (err) {
    return errorResponse(err, `${req.method} ${path}`);
  }
}
