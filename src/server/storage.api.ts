import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { cleanPlan, runClean, type CleanOptions } from "../attachments/attachments.clean.ts";
import { deleteImages, restoreDeleted, type ImageKey } from "../attachments/attachments.delete.ts";
import type { CleanPreview, CleanResult, DeleteResult, Page, StorageGroup, StorageItem, StorageSummary } from "../attachments/storage.types.ts";
import { biggestImages, storageGroups, storageSummary, STORAGE_PAGE_MAX, type GroupQuery, type ItemQuery, type SessionLookup } from "../attachments/attachments.usage.ts";
import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import type { ApiModule } from "./api.routes.ts";
import { privatePath } from "./privacy.state.ts";
import { CLEAN, cleanPath, isStorageWriteRoute, parseDays, parseScope, routeStorageWrite, STORAGE_API } from "./storage.write.api.ts";
import { chatTitle, FIRST_PROMPT_SQL } from "./workspace.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";

// GET /api/storage[/groups|/items|/clean]: what stored chat images take, by project and chat, the biggest files, and what a
// clean would remove. Read-only and agent-safe; same-origin only, as the images themselves. Writes are in storage.write.api.ts.

const GROUPS = `${STORAGE_API}/groups`;
const ITEMS = `${STORAGE_API}/items`;
const STATUS = { forbidden: 403, notAllowed: 405 } as const;
/** Longest project id (a path) or cursor key accepted. */
const MAX_KEY_CHARS = 4096;
const GROUP_CURSOR = /^\d{1,16}:[^\n]+$/;
const ITEM_CURSOR = /^\d{1,16}:[0-9a-f]{64}$/;
const NO_STORE = { "cache-control": "no-store" };

/** The attachments service the routes call (attachments.usage/clean/delete); tests inject fakes. */
export interface StoragePort {
  summary(): Promise<StorageSummary>;
  groups(q: GroupQuery, sessionInfo: SessionLookup): Page<StorageGroup>;
  items(q: ItemQuery, sessionInfo: SessionLookup): Page<StorageItem>;
  preview(o: CleanOptions): CleanPreview;
  /** Throws CliError reason "locked" while another clean holds the storage lock. */
  clean(o: CleanOptions): Promise<CleanResult>;
  delete(items: ImageKey[], o: { dryRun: boolean }): DeleteResult;
  /** How many images came back. */
  restore(batch: string): number;
}

/** The manager id (what `#/workspace?chat=` opens) of each session a manager runs or started as, from one read of the host state. */
export function managerIdsBySession(): Map<string, string> {
  const out = new Map<string, string>();
  let managers: Pick<ManagerRecord, "id" | "sessionId">[];
  try {
    managers = loadState().managers;
  } catch (err) {
    // A broken state file costs only the chat links; the host reports and repairs it.
    console.warn(`storage: chat links skipped, host state unreadable: ${(err as Error).message}`);
    return out;
  }
  for (const m of managers) {
    if (typeof m.id !== "string") continue;
    out.set(m.id, m.id);
    if (typeof m.sessionId === "string") out.set(m.sessionId, m.id);
  }
  return out;
}

/**
 * Sessions from the server's db, with the manager that runs each (one host-state read per lookup, never one per row): the
 * project id is the one GET /api/workspace/roots shows (masked in privacy mode).
 */
export const sessionLookup = (db: Database, managers: () => Map<string, string> = managerIdsBySession): SessionLookup => (ids) => {
  if (!ids.length) return new Map();
  const rows = db.query<{ id: string; project_cwd: string | null; title: string | null; main_agent: string | null; first: string | null }, [string]>(
    `SELECT s.id, s.project_cwd, s.title, s.main_agent, ${FIRST_PROMPT_SQL} AS first FROM sessions s WHERE s.id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(ids));
  const byManager = managers();
  return new Map(rows.map((r) => {
    const managerId = byManager.get(r.id);
    return [r.id, { root: r.project_cwd ? privatePath(r.project_cwd) : null, title: chatTitle(r, r.project_cwd ?? ""), ...(managerId ? { managerId } : {}) }];
  }));
};

/** `limit`: absent (the service's default) or a whole number from 1 to PAGE_MAX. */
function limitOf(url: URL): number | undefined {
  const raw = url.searchParams.get("limit");
  if (raw === null) return undefined;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 1 && n <= STORAGE_PAGE_MAX)) throw new CliError(`limit: expected a whole number from 1 to ${STORAGE_PAGE_MAX}`);
  return n;
}

function cursorOf(url: URL, shape: RegExp): string | undefined {
  const raw = url.searchParams.get("cursor");
  if (raw === null) return undefined;
  if (raw.length > MAX_KEY_CHARS || !shape.test(raw)) throw new CliError("cursor: use the previous page's next");
  return raw;
}

function projectOf(url: URL): string | undefined {
  const raw = url.searchParams.get("project");
  if (raw === null) return undefined;
  if (raw.length === 0 || raw.length > MAX_KEY_CHARS) throw new CliError("project: expected a project id from a by=project page");
  return raw;
}

function groups(db: Database, url: URL, store: StoragePort): Page<StorageGroup> {
  const by = url.searchParams.get("by") ?? "project";
  if (by !== "project" && by !== "chat") throw new CliError("by: expected project or chat");
  const project = projectOf(url);
  if (project !== undefined && by !== "chat") throw new CliError("project: only with by=chat");
  return store.groups({ by, ...(project !== undefined ? { project } : {}), cursor: cursorOf(url, GROUP_CURSOR), limit: limitOf(url) }, sessionLookup(db));
}

function items(db: Database, url: URL, store: StoragePort): Page<StorageItem> {
  const chat = url.searchParams.get("chat");
  const project = projectOf(url);
  if (chat !== null && !isSafeSessionId(chat)) throw new CliError("chat: expected a chat id (UUID)");
  if (chat !== null && project !== undefined) throw new CliError("chat and project: give one");
  return store.items({ ...(chat !== null ? { chat } : {}), ...(project !== undefined ? { project } : {}), cursor: cursorOf(url, ITEM_CURSOR), limit: limitOf(url) }, sessionLookup(db));
}

async function routeRead(db: Database, url: URL, req: Request | undefined, store: StoragePort): Promise<Response> {
  const site = req?.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return fail(STATUS.forbidden, "forbidden origin");
  const path = cleanPath(url.pathname);
  try {
    if (path === STORAGE_API) return Response.json(await store.summary(), { headers: NO_STORE });
    if (path === GROUPS) return Response.json(groups(db, url, store), { headers: NO_STORE });
    if (path === ITEMS) return Response.json(items(db, url, store), { headers: NO_STORE });
    if (path === CLEAN) {
      const days = url.searchParams.get("olderThanDays");
      return Response.json(store.preview({ olderThanDays: parseDays(days ?? undefined), scope: parseScope(url.searchParams.get("scope")) }), { headers: NO_STORE });
    }
    return fail(STATUS.notAllowed, "method not allowed");
  } catch (err) {
    return errorResponse(err, `GET ${path}`);
  }
}

/** The /api/storage module with the attachments service injectable. */
export const makeStorageModule = (store: StoragePort): ApiModule => ({
  matches: (p) => cleanPath(p) === STORAGE_API || p.startsWith(`${STORAGE_API}/`),
  isWrite: isStorageWriteRoute,
  read: (db, url, req) => routeRead(db, url, req, store),
  write: (req, _db, pathname, session, port) => routeStorageWrite(req, pathname, session, port, store),
});

/** The real service, from src/attachments. */
export const STORAGE_SERVICE: StoragePort = {
  summary: () => storageSummary(),
  groups: (q, lookup) => storageGroups(q, lookup),
  items: (q, lookup) => biggestImages(q, lookup),
  preview: (o) => cleanPlan(o),
  clean: (o) => runClean(o),
  delete: (items, o) => deleteImages(items, o),
  restore: (batch) => restoreDeleted(batch),
};

export const storageModule: ApiModule = makeStorageModule(STORAGE_SERVICE);
