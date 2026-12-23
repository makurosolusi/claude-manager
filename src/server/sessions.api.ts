import { isAbsolute } from "node:path";
import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { archiveSessions, assertIdCount, forgetSessions, NotArchivedError, sessionIds, unarchiveSessions } from "../db/sessions.archive.repository.ts";
import { sessionFacets, sessionGroups, sessionsPage } from "../db/sessions.repository.ts";
import { withWriteLock } from "../ingest/ingest.lock.ts";
import { pageQuery, sessionFilter, sessionGroupBy, sessionQuery, wantsFacets } from "./dashboard.params.ts";
import type { ArchiveResult, SessionGroups, SessionsResponse } from "./dashboard.types.ts";
import { HttpError } from "./filter.params.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { privatePath } from "./privacy.state.ts";
import { configured, listRow } from "./sessions.rows.ts";
import { keepOpen } from "./workspace.chats.closing.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

const ARCHIVE_PATH = "/api/sessions/archive";
const FORGET_PATH = "/api/sessions/forget";
const WRITE_METHOD: Record<string, string> = { [ARCHIVE_PATH]: "PUT", [FORGET_PATH]: "POST" };
const METHOD_NOT_ALLOWED = 405;

/** True for the session archive / forget paths (the list and groups stay in dashboard.api.ts). */
export const isSessionsPath = (pathname: string) => Object.hasOwn(WRITE_METHOD, trim(pathname));

/** True for PUT archive and POST forget. */
export const isSessionsWriteRoute = (method: string, pathname: string) => WRITE_METHOD[trim(pathname)] === method;

const configuredArchiveEmpty = () => configured().archiveEmpty;

/** GET /api/sessions: filtered in SQL by `?archived=exclude|only|include` (default exclude), with the archived count. */
export function sessionsResponse(db: Database, url: URL, now = Date.now()): SessionsResponse {
  const { archiveEmpty, storePromptText } = configured();
  const f = sessionFilter(url, archiveEmpty);
  const q = sessionQuery(url);
  const found = sessionsPage(db, f, pageQuery(url), q, now, { titles: storePromptText });
  const page = { ...found, items: found.items.map((r) => listRow(r, storePromptText)) };
  if (!wantsFacets(url)) return page;
  const facets = sessionFacets(db, f, q.q, now);
  return { ...page, facets: { ...facets, project: facets.project.map((p) => ({ ...p, value: privatePath(p.value) })) } };
}

/** GET /api/sessions/groups: same filters (archived included) as the list. */
export function sessionGroupsResponse(db: Database, url: URL, now = Date.now()): SessionGroups {
  const found = sessionGroups(db, sessionGroupBy(url), sessionFilter(url, configuredArchiveEmpty()), sessionQuery(url).q, now);
  return found.by === "project" ? { ...found, groups: found.groups.map((g) => ({ ...g, key: isAbsolute(g.key) ? privatePath(g.key) : g.key })) } : found;
}

/** GET on a sessions write path: nothing to read (archive and forget are write-only). */
export const routeSessionsRead = async (): Promise<Response> => fail(METHOD_NOT_ALLOWED, "method not allowed");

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
  keepOpen(remove); // the Workspace's Undo: an archived chat that is not closed yet stays open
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

/** PUT archive, POST forget (Host check already done): write guard first, then validate and write. */
export async function routeSessionsWrite(req: Request, db: Database, pathname: string, session: WriteSession, port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isSessionsWriteRoute(req.method, pathname) });
  if (!checked.ok) return checked.res;
  const path = trim(pathname);
  try {
    // Queued behind the background sync's open per-file transaction: a write never joins (and dies with) its rollback.
    return await withWriteLock(db, () => {
      if (path === ARCHIVE_PATH) return Response.json(archive(db, checked.body));
      return forget(db, checked.body);
    });
  } catch (err) {
    return errorResponse(err, `${req.method} ${path}`);
  }
}
