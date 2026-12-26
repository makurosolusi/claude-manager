import { closeSync, openSync, readSync } from "node:fs";
import { imagesOfContent } from "../attachments/attachments.blocks.ts";
import { blobPath, listFor, parseCursor } from "../attachments/attachments.store.ts";
import { thumbFor } from "../attachments/attachments.thumbs.ts";
import { blobUse } from "../attachments/attachments.trash.ts";
import { ATTACHMENTS_API, MISSING, SHA256_KEY, TRANSCRIPT_KEY } from "../attachments/attachments.types.ts";
import { findTranscript, isSafeSessionId } from "../managers/transcript.read.ts";
import { sniffImage } from "../workspace.image.ts";
import type { ApiModule } from "./api.routes.ts";

// GET /api/attachments?manager=<id>[&before=&limit=&kind=user|tool]  a chat's stored images, newest first (by whom, when).
// GET /api/attachments/<key>[?size=thumb]  one image: a stored blob by sha256 (or its thumbnail), or one image read back from a transcript line.
// Read-only, behind the same access gate as the transcript API (loopback, paired device, tunnel); never cross-site.

/** Longest transcript line read back for one image (a turn holds at most 10 images of ~5 MB base64). */
export const MAX_LINE_BYTES = 64 * 1024 * 1024;
const CHUNK = 256 * 1024;
const NEWLINE = 0x0a;
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, notAllowed: 405, tooLarge: 413 } as const;
/** A blob never changes under its sha; a transcript line never changes once written, but its key is not a hash. A blob no live message names may be purged, so it is not kept. */
const CACHE = { blob: "private, max-age=31536000, immutable", unnamed: "private, no-store", transcript: "private, max-age=86400" } as const;

const fail = (status: number, error: string, more: object = {}) => Response.json({ error, ...more }, { status, headers: { "cache-control": "no-store" } });

function image(bytes: Uint8Array, cache: string): Response {
  const type = sniffImage(bytes);
  if (!type) return fail(HTTP.notFound, MISSING.unreadable);
  return new Response(bytes as BodyInit, {
    headers: { "content-type": type.mediaType, "cache-control": cache, "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "content-disposition": "inline" },
  });
}

/** The line that starts at `offset` (it must start a line), or null when it does not or is longer than MAX_LINE_BYTES. */
export function lineAt(path: string, offset: number): Buffer | null {
  const fd = openSync(path, "r");
  try {
    if (offset > 0) {
      const prev = Buffer.alloc(1);
      if (readSync(fd, prev, 0, 1, offset - 1) !== 1 || prev[0] !== NEWLINE) return null;
    }
    const parts: Buffer[] = [];
    for (let pos = offset, total = 0; total < MAX_LINE_BYTES; ) {
      const buf = Buffer.alloc(CHUNK);
      const n = readSync(fd, buf, 0, CHUNK, pos);
      if (n === 0) return total ? Buffer.concat(parts) : null;
      const end = buf.subarray(0, n).indexOf(NEWLINE);
      parts.push(buf.subarray(0, end >= 0 ? end : n));
      if (end >= 0) return Buffer.concat(parts);
      pos += n;
      total += n;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

/** The thumbnail file of a stored image (built on first ask), or null to serve the full image. */
export type ThumbFor = (sha: string) => Promise<string | null>;

async function serve(key: string, thumb: ThumbFor | null): Promise<Response> {
  if (SHA256_KEY.test(key)) {
    const file = Bun.file(blobPath(key));
    if (!(await file.exists())) return fail(HTTP.notFound, MISSING.removed);
    const use = blobUse(key);
    if (use.deletedIn) return fail(HTTP.notFound, MISSING.deleted, { reason: "deleted", batch: use.deletedIn }); // the page offers Restore
    const small = thumb ? await thumb(key) : null; // checked first, so a deleted picture never gets a thumbnail built
    return image(new Uint8Array(await Bun.file(small ?? blobPath(key)).arrayBuffer()), use.live ? CACHE.blob : CACHE.unnamed);
  }
  const m = TRANSCRIPT_KEY.exec(key);
  if (!m) return fail(HTTP.badRequest, "attachment key: expected a sha256 or a transcript key");
  const path = findTranscript(m[1]!);
  if (!path) return fail(HTTP.notFound, MISSING.removed);
  const line = lineAt(path, Number(m[2]));
  if (!line) return fail(HTTP.notFound, MISSING.unreadable);
  let entry: { message?: { content?: unknown }; attachment?: { prompt?: unknown } }; // a message read mid-turn keeps its pictures in `attachment.prompt`
  try {
    entry = JSON.parse(line.toString("utf8"));
  } catch (err) {
    console.error(`attachments: transcript ${m[1]} line at ${m[2]} is not JSON: ${(err as Error).message}`);
    return fail(HTTP.notFound, MISSING.unreadable);
  }
  const found = imagesOfContent(entry.message?.content ?? entry.attachment?.prompt)[Number(m[3])];
  return found ? image(new Uint8Array(Buffer.from(found.data, "base64")), CACHE.transcript) : fail(HTTP.notFound, MISSING.removed);
}

function list(url: URL): Response {
  const manager = url.searchParams.get("manager");
  if (!isSafeSessionId(manager)) return fail(HTTP.badRequest, "manager: expected a chat id (UUID)");
  const raw = { before: url.searchParams.get("before"), limit: url.searchParams.get("limit") };
  const before = raw.before === null ? undefined : parseCursor(raw.before);
  const limit = raw.limit === null ? undefined : Number(raw.limit);
  if (before === null) return fail(HTTP.badRequest, "invalid before: use the previous page's next");
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) return fail(HTTP.badRequest, `invalid limit "${raw.limit}"`);
  const kind = url.searchParams.get("kind") ?? undefined;
  if (kind !== undefined && kind !== "user" && kind !== "tool") return fail(HTTP.badRequest, `invalid kind "${kind}": expected user or tool`);
  return Response.json(listFor(manager, { before, limit, kind }), { headers: { "cache-control": "no-store" } });
}

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const THUMB = "thumb";

/** The module, with the thumbnail builder injectable for tests. `?size=thumb` asks for the small preview of a stored image. */
export const makeAttachmentsModule = (thumb: ThumbFor): ApiModule => ({
  matches: (p) => clean(p) === ATTACHMENTS_API || p.startsWith(`${ATTACHMENTS_API}/`),
  isWrite: () => false,
  read(_db, url, req) {
    const site = req?.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return fail(HTTP.forbidden, "forbidden origin");
    const path = clean(url.pathname);
    if (path === ATTACHMENTS_API) return list(url);
    const size = url.searchParams.get("size");
    if (size !== null && size !== THUMB) return fail(HTTP.badRequest, `size: expected ${THUMB}`);
    let key: string;
    try {
      key = decodeURIComponent(path.slice(ATTACHMENTS_API.length + 1));
    } catch (err) {
      return fail(HTTP.badRequest, `attachment key: ${(err as Error).message}`); // a bad % escape
    }
    return serve(key, size === THUMB ? thumb : null);
  },
  write: async () => fail(HTTP.notAllowed, "attachments are read-only"),
});

export const attachmentsModule: ApiModule = makeAttachmentsModule((sha) => thumbFor(sha));
