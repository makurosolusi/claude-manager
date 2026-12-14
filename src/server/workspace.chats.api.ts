import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { ARCHIVE_EMPTY_SESSIONS, loadConfig } from "../config/config.store.ts";
import { archiveSessions, assertIdCount, MANUAL_SQL, MAX_SESSION_IDS, sessionIds } from "../db/sessions.archive.repository.ts";
import { HostDownError } from "../host/host.client.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { withWriteLock } from "../ingest/ingest.lock.ts";
import { sync } from "../ingest/ingest.service.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { runningWorkers } from "./managers.service.ts";
import { pathOfId } from "./privacy.state.ts";
import { rootParam } from "./workspace.api.ts";
import { restoreTrash, trashSessions, type TrashResult } from "./workspace.chats.trash.ts";
import { defaultCaller, errorResponse, fail, type HostCaller } from "./workspace.http.ts";
import { loadSidebar } from "./workspace.sidebar.store.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// /api/workspace/chats/*: Delete (to the trash, with Undo) and the clean-up of old chats. Writes are the owner's only; an agent's
// in-process request is refused. A chat with a running turn or running workers is never deleted: it is skipped with its reason,
// as are ids already removed, so a delete is tolerant (a double click, a stale list) and the rest still goes.

const BASE = "/api/workspace/chats";
const CLEANUP = `${BASE}/cleanup`;
const TRASH = `${BASE}/trash`;
const UNTRASH = `${BASE}/untrash`;
const ARCHIVE_STALE = `${BASE}/archive-stale`;
const WRITES = [TRASH, UNTRASH, ARCHIVE_STALE];
const STATUS = { forbidden: 403 } as const;
const MAX_DAYS = 3650;
const DAY_MS = 86_400_000;
/** A chat active within this long may still be open in a terminal, so it is not deleted. */
const RECENT_MS = 2 * 60_000;
/** Statuses with a turn in flight (a chat waiting on an approval counts: its turn is not over). */
const RUNNING = new Set(["starting", "working", "needs_you"]);
/** Stale-chat windows the clean-up dialog previews. */
const PREVIEW_DAYS = [7, 30] as const;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const sessionOf = (m: ManagerRecord) => m.sessionId ?? m.id;

/** Live managers from the host; a stopped host means none (nothing can be running then). */
async function liveManagers(call: HostCaller): Promise<ManagerRecord[]> {
  try {
    return ((await call({ verb: "list", args: {} })) as { managers: ManagerRecord[] }).managers;
  } catch (err) {
    if (err instanceof HostDownError) return [];
    throw err;
  }
}

/** Why each running chat of `ids` cannot be deleted (id → reason); empty when all can. */
export function runningReasons(managers: readonly ManagerRecord[], ids: readonly string[], now = Date.now()): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of managers) {
    const id = [m.id, m.sessionId].find((x) => x !== undefined && ids.includes(x));
    if (id === undefined) continue;
    const workers = runningWorkers(sessionOf(m), now);
    if (RUNNING.has(m.status)) out.set(id, m.status === "needs_you" ? "it is waiting for you" : "it is working");
    else if (workers > 0) out.set(id, `${workers} worker${workers === 1 ? " is" : "s are"} still running`);
  }
  return out;
}

/** Root id of the page to the stored paths of its sessions: the real folder and the path as Claude recorded it. */
function rootPaths(db: Database, id: unknown): [string, string] {
  if (typeof id !== "string") throw new CliError("root: expected a project id");
  const real = rootParam(db, new URL(`http://local/?${new URLSearchParams({ root: id })}`));
  return [real, pathOfId(id)];
}

const days = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_DAYS) throw new CliError(`days: expected a whole number from 1 to ${MAX_DAYS}`);
  return v;
};

/** Sessions of the root that are idle: not archived by hand, quiet for `n` days, with no manager and not pinned. */
function staleIds(db: Database, paths: [string, string], n: number, live: ReadonlySet<string>, now: number): string[] {
  const cutoff = new Date(now - n * DAY_MS).toISOString();
  const pinned = new Set(loadSidebar().doc.pinnedChats);
  return db.query<{ id: string }, [string, string, string]>(`SELECT s.id FROM sessions s WHERE s.project_cwd IN (?, ?) AND ${MANUAL_SQL("s")} = 0 AND COALESCE(s.last_ts, '') < ?`)
    .all(paths[0], paths[1], cutoff).map((r) => r.id).filter((id) => !live.has(id) && !pinned.has(id));
}

/** Manually archived sessions of the root, up to one call's worth. */
const archivedIds = (db: Database, paths: [string, string]): string[] =>
  db.query<{ id: string }, [string, string, number]>(`SELECT s.id FROM sessions s WHERE s.project_cwd IN (?, ?) AND ${MANUAL_SQL("s")} = 1 ORDER BY s.last_ts LIMIT ?`)
    .all(paths[0], paths[1], MAX_SESSION_IDS + 1).map((r) => r.id);

async function cleanup(db: Database, url: URL, call: HostCaller): Promise<Response> {
  const paths = rootPaths(db, url.searchParams.get("root"));
  const live = new Set((await liveManagers(call)).flatMap((m) => [m.id, sessionOf(m)]));
  const now = Date.now();
  return Response.json({ stale: Object.fromEntries(PREVIEW_DAYS.map((n) => [n, staleIds(db, paths, n, live, now).length])), archived: archivedIds(db, paths).length });
}

/**
 * Deletes what can go and skips the rest with a reason each: running chats, chats active a moment ago, ids already removed.
 * Nothing to delete (an empty list, an empty archive) is a no-op answer, never an error. `dryRun` answers what would go
 * (`ids`) and what would be skipped, so the page stops only chats that will be deleted.
 */
async function trash(db: Database, body: Record<string, unknown>, call: HostCaller): Promise<Response> {
  const all = body.archived === true; // "Empty archive": every manually archived chat of the root
  const ids = all ? archivedIds(db, rootPaths(db, body.root)) : sessionIds(body.ids ?? [], "ids");
  const more = ids.length > MAX_SESSION_IDS;
  const batch = ids.slice(0, MAX_SESSION_IDS);
  assertIdCount(batch.length);
  const busy = batch.length ? runningReasons(await liveManagers(call), batch) : new Map<string, string>();
  const recent = db.query<{ id: string }, [string, string]>("SELECT s.id FROM sessions s WHERE s.id IN (SELECT value FROM json_each(?)) AND s.last_ts > ?").all(JSON.stringify(batch), new Date(Date.now() - RECENT_MS).toISOString());
  for (const r of recent) if (!busy.has(r.id)) busy.set(r.id, "it was active a moment ago and may be open in a terminal");
  const kept = [...busy].map(([id, reason]) => ({ id, reason }));
  const go = batch.filter((id) => !busy.has(id));
  if (body.dryRun === true) return Response.json({ dryRun: true, ids: go, skipped: kept });
  const result: TrashResult = go.length ? trashSessions(db, go, ARCHIVE_EMPTY_SESSIONS) : { batch: "", trashed: [], skipped: [] };
  return Response.json({ ...result, skipped: [...kept, ...result.skipped], more });
}

async function archiveStale(db: Database, body: Record<string, unknown>, call: HostCaller): Promise<Response> {
  const paths = rootPaths(db, body.root);
  const live = new Set((await liveManagers(call)).flatMap((m) => [m.id, sessionOf(m)]));
  const ids = staleIds(db, paths, days(body.days), live, Date.now()); // all of them, so the count matches the preview
  return Response.json({ archived: ids.length ? archiveSessions(db, ids) : 0, ids });
}

async function put(req: Request, db: Database, pathname: string, session: WriteSession, port: number, call: HostCaller): Promise<Response> {
  const path = clean(pathname);
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: WRITES.includes(path) && req.method === "POST" });
  if (!checked.ok) return checked.res;
  if (callerOfRequest(req)?.agent) return fail(STATUS.forbidden, "Only the owner deletes or cleans up chats; an agent may not");
  const body = (typeof checked.body === "object" && checked.body !== null ? checked.body : {}) as Record<string, unknown>;
  try {
    // Queued behind the background sync, as the sessions archive and forget writes are.
    const res = await withWriteLock(db, async () => {
      if (path === TRASH) return trash(db, body, call);
      if (path === ARCHIVE_STALE) return archiveStale(db, body, call);
      if (typeof body.batch !== "string") throw new CliError("batch: expected the trash batch id from the delete answer");
      return Response.json(restoreTrash(db, body.batch));
    });
    // Undo: read the restored transcripts now (outside the lock, sync takes it per file) so the chat is back in the list at once.
    if (path === UNTRASH && res.ok) await sync(db).catch((err: unknown) => console.warn(`workspace: sync after Undo failed, the next tick will read the chats: ${(err as Error).message}`));
    return res;
  } catch (err) {
    return errorResponse(err, `POST ${path}`);
  }
}

/** The module, with the host caller injectable for tests. */
export const makeChatsModule = (call: HostCaller): ApiModule => ({
  matches: (p) => clean(p) === CLEANUP || WRITES.includes(clean(p)),
  isWrite: (method, p) => method === "POST" && WRITES.includes(clean(p)),
  read: async (db, url) => {
    if (clean(url.pathname) !== CLEANUP) return fail(405, "method not allowed");
    try { return await cleanup(db, url, call); } catch (err) { return errorResponse(err, `GET ${CLEANUP}`); }
  },
  write: (req, db, pathname, session, port) => put(req, db, pathname, session, port, call),
});

export const chatsModule: ApiModule = makeChatsModule(defaultCaller);
