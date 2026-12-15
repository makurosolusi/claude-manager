import { CliError } from "../cli.error.ts";
import { CLEAN_MAX_DAYS, type CleanOptions } from "../attachments/attachments.clean.ts";
import { DELETE_MAX } from "../attachments/attachments.delete.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { StoragePort } from "./storage.api.ts";
import { storageError } from "./storage.sessions.ts";
import { fail } from "./workspace.http.ts";
import { checkWrite, type WriteSession } from "./write.guard.ts";

// POST /api/storage/{delete,restore,clean}: the owner deletes single chat images (to the trash, with Undo), restores them, and
// cleans old ones for good. Every one is the owner's own: an agent's in-process request is refused, as the chat delete is.
// The page sends `If-Match: *`; these writes keep no version, so it is not read.

export const STORAGE_API = "/api/storage";
const DELETE = `${STORAGE_API}/delete`;
const RESTORE = `${STORAGE_API}/restore`;
export const CLEAN = `${STORAGE_API}/clean`;
const WRITES = [DELETE, RESTORE, CLEAN];
const STATUS = { forbidden: 403 } as const;
/** Longest id or batch accepted: far above a UUID, a tool call id or a batch name. */
const MAX_ID_CHARS = 200;
const ID_RE = /^[\w.:-]+$/;
const SCOPES = ["all", "trash"] as const;

export const cleanPath = (p: string) => p.replace(/\/+$/, "") || "/";
export const isStorageWriteRoute = (method: string, p: string) => method === "POST" && WRITES.includes(cleanPath(p));

/** `olderThanDays`: a whole number of days from 0 to CLEAN_MAX_DAYS. */
export function parseDays(v: unknown): number {
  const n = typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > CLEAN_MAX_DAYS) throw new CliError(`olderThanDays: expected a whole number from 0 to ${CLEAN_MAX_DAYS}`);
  return n;
}

/** `scope`: "all" (the default) or "trash". */
export function parseScope(v: unknown): CleanOptions["scope"] {
  if (v === undefined || v === null || v === "") return "all";
  if (!SCOPES.includes(v as CleanOptions["scope"])) throw new CliError(`scope: expected ${SCOPES.join(" or ")}`);
  return v as CleanOptions["scope"];
}

const idOf = (v: unknown, what: string): string => {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_ID_CHARS || !ID_RE.test(v)) throw new CliError(`${what}: expected an id of letters, digits, '.', ':', '_' or '-'`);
  return v;
};

/** `items`: 1 to DELETE_MAX images, each a message uuid (or tool call id) and the image's index in it. */
function parseItems(v: unknown): { uuid: string; idx: number }[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > DELETE_MAX) throw new CliError(`items: expected 1 to ${DELETE_MAX} images`);
  return v.map((it: unknown, i) => {
    const o = (typeof it === "object" && it !== null ? it : {}) as Record<string, unknown>;
    if (typeof o.idx !== "number" || !Number.isSafeInteger(o.idx) || o.idx < 0) throw new CliError(`items[${i}].idx: expected the image's index (0 or more)`);
    return { uuid: idOf(o.uuid, `items[${i}].uuid`), idx: o.idx };
  });
}

async function run(path: string, body: Record<string, unknown>, store: StoragePort): Promise<unknown> {
  if (path === DELETE) {
    if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") throw new CliError("dryRun: expected true or false");
    return store.delete(parseItems(body.items), { dryRun: body.dryRun === true });
  }
  if (path === RESTORE) return { restored: await store.restore(idOf(body.batch, "batch")) };
  if (body.confirm !== true) throw new CliError("confirm: expected true; GET the clean preview first");
  return store.clean({ olderThanDays: parseDays(body.olderThanDays), scope: parseScope(body.scope) });
}

/** One storage write, after the write gate; a held storage lock answers 423 (CliError "locked" from the service). */
export async function routeStorageWrite(req: Request, pathname: string, session: WriteSession, port: number, store: StoragePort): Promise<Response> {
  const path = cleanPath(pathname);
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isStorageWriteRoute(req.method, path) });
  if (!checked.ok) return checked.res;
  if (callerOfRequest(req)?.agent) return fail(STATUS.forbidden, "Only the owner deletes, restores or cleans stored chat images; an agent may not");
  const body = (typeof checked.body === "object" && checked.body !== null ? checked.body : {}) as Record<string, unknown>;
  try {
    return Response.json(await run(path, body, store), { headers: { "cache-control": "no-store" } });
  } catch (err) {
    return storageError(err, `POST ${path}`);
  }
}
