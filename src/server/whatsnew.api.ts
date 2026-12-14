import { join } from "node:path";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { checkWrite } from "./write.guard.ts";
import { loadNotes, mediaDir } from "../whatsnew/whatsnew.source.ts";
import { loadSeen, markAllSeen, markToast } from "../whatsnew/whatsnew.seen.store.ts";
import { DEFAULT_PAGE, whatsnewView } from "../whatsnew/whatsnew.view.ts";

// GET /api/whatsnew?offset=0&limit=10: the running build's release notes, paged, with the owner's seen state (WhatsnewView).
// PUT /api/whatsnew/seen {all: true} | {toastFor: "<build key>"}: the owner's Mark all as seen or toast shown; an agent is refused.
// GET /api/whatsnew/media/<name>: an item's image. Each dashboard (a remote's too) serves the notes of its own binary.

export const WHATSNEW_PATH = "/api/whatsnew";
export const SEEN_PATH = "/api/whatsnew/seen";
export const MEDIA_PREFIX = "/api/whatsnew/media/";
const STATUS = { badRequest: 400, forbidden: 403, notFound: 404, internal: 500 } as const;
const NO_STORE = { "Cache-Control": "no-store" };
const SEEN_MAX_BYTES = 1024;
const MAX_KEY = 200;
const SAFE_NAME = /^[\w-]+(\.[\w-]+)*$/;
const MEDIA_MAX_AGE_S = 3600;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

/** A non-negative integer query value, `fallback` when absent; null when it is not one. */
function intParam(url: URL, name: string, fallback: number): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "") return fallback;
  return /^\d{1,6}$/.test(raw) ? Number(raw) : null;
}

function read(url: URL): Response {
  const offset = intParam(url, "offset", 0);
  const limit = intParam(url, "limit", DEFAULT_PAGE);
  if (offset === null || limit === null) return fail(STATUS.badRequest, "offset and limit must be whole numbers");
  const notes = loadNotes();
  return Response.json(whatsnewView(notes, loadSeen(notes), offset, limit), { headers: NO_STORE });
}

async function media(pathname: string): Promise<Response> {
  const raw = pathname.slice(MEDIA_PREFIX.length);
  const name = /%(?![0-9a-f]{2})/i.test(raw) ? "" : decodeURIComponent(raw);
  if (!SAFE_NAME.test(name) || name.includes("..")) return fail(STATUS.badRequest, "media name must be a plain file name");
  const file = Bun.file(join(mediaDir(), name));
  if (!(await file.exists())) return fail(STATUS.notFound, `no media ${name}`);
  return new Response(file, { headers: { "Content-Type": file.type, "Cache-Control": `public, max-age=${MEDIA_MAX_AGE_S}` } });
}

async function put(req: Request, session: Parameters<ApiModule["write"]>[3], port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true, maxBytes: SEEN_MAX_BYTES });
  if (!checked.ok) return checked.res;
  if (callerOfRequest(req)?.agent) return fail(STATUS.forbidden, "Only the owner marks What's new as seen; an agent may not change it");
  const body = checked.body as { all?: unknown; toastFor?: unknown } | null | undefined;
  const all = body?.all === true;
  const toast = typeof body?.toastFor === "string" && body.toastFor.length > 0 && body.toastFor.length <= MAX_KEY ? body.toastFor : null;
  if (all === (toast !== null)) return fail(STATUS.badRequest, `send {"all": true} or {"toastFor": "<build key, up to ${MAX_KEY} characters>"}`);
  try {
    const notes = loadNotes();
    const seen = all ? markAllSeen(notes) : markToast(notes, toast!);
    return Response.json(whatsnewView(notes, seen), { headers: NO_STORE });
  } catch (err) {
    console.error(`whatsnew: PUT ${SEEN_PATH}: ${(err as Error).message}`);
    return fail(STATUS.internal, `PUT ${SEEN_PATH}: ${(err as Error).message}`);
  }
}

export const whatsnewModule: ApiModule = {
  matches: (p) => clean(p) === WHATSNEW_PATH || clean(p) === SEEN_PATH || p.startsWith(MEDIA_PREFIX),
  isWrite: (method, p) => method === "PUT" && clean(p) === SEEN_PATH,
  read: (_db, url) => {
    const p = clean(url.pathname);
    if (p === WHATSNEW_PATH) return read(url);
    if (url.pathname.startsWith(MEDIA_PREFIX)) return media(url.pathname);
    return undefined;
  },
  write: (req, _db, _pathname, session, port) => put(req, session, port),
};
