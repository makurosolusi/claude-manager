import { DOWNLOADS_LIST_MAX, downloadPath, listDownloads } from "../browser/browser.downloads.ts";
import { isSessionId } from "../browser/browser.registry.ts";
import { answerUpload, UPLOAD_MAX_BYTES } from "./browser.chooser.ts";
import { fail, STATUS } from "./policy.api.ts";

// A browser session's files, owner only (routed and guarded by browser.api.ts: agents are refused, reads need the token):
//   GET  /api/browser/sessions/:id/downloads[?limit=n] -> [{ name, size, mtime }] newest first (limit 1-200, default 200)
//   GET  /api/browser/sessions/:id/downloads/:name    -> the file, as an attachment
//   POST /api/browser/sessions/:id/upload             -> { ok, error? } (multipart, field "files": answers the page's open file chooser)

export const DOWNLOADS_RE = /^\/api\/browser\/sessions\/([^/]+)\/downloads$/;
export const DOWNLOAD_FILE_RE = /^\/api\/browser\/sessions\/([^/]+)\/downloads\/([^/]+)$/;
export const UPLOAD_RE = /^\/api\/browser\/sessions\/([^/]+)\/upload$/;
/** Room for the multipart envelope around the largest upload. */
export const UPLOAD_BODY_MAX = UPLOAD_MAX_BYTES + 1024 * 1024;
const BAD_ID = "id: expected a browser session id (b-...)";
const MULTIPART = "multipart/form-data";

/** Decodes one path part; null when it is not valid percent-encoding. */
function decode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null; // a malformed escape is a bad name, answered as 400 by the caller
  }
}

/** A name for filename*= (RFC 5987): percent-encoded, including the ' ( ) * that encodeURIComponent leaves. */
export const rfc5987 = (name: string): string => encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** True for a GET this file serves. */
export const isDownloadsRead = (path: string) => DOWNLOADS_RE.test(path) || DOWNLOAD_FILE_RE.test(path);

/** The list or one file; 400 on a bad id or name, 404 when there is no such file. */
export function readDownloads(path: string, url: URL): Response {
  const file = DOWNLOAD_FILE_RE.exec(path);
  const id = decode((file ?? DOWNLOADS_RE.exec(path))![1]!);
  if (id === null || !isSessionId(id)) return fail(STATUS.badRequest, BAD_ID);
  if (!file) {
    const raw = url.searchParams.get("limit");
    const limit = raw === null ? DOWNLOADS_LIST_MAX : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > DOWNLOADS_LIST_MAX) return fail(STATUS.badRequest, `limit: an integer 1-${DOWNLOADS_LIST_MAX}`);
    return Response.json(listDownloads(id, limit).files, { headers: { "Cache-Control": "no-store" } });
  }
  const name = decode(file[2]!);
  if (name === null) return fail(STATUS.badRequest, "name: not a valid file name");
  const real = downloadPath(id, name);
  if (!real) return fail(STATUS.notFound, `no download ${JSON.stringify(name.slice(0, 80))} in ${id}`);
  return new Response(Bun.file(real), {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${rfc5987(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  });
}

/** Answers the session's open file chooser with the multipart `files` parts of a body already read and size-capped. */
export async function uploadRoute(path: string, type: string, bytes: Uint8Array): Promise<Response> {
  const id = decode(UPLOAD_RE.exec(path)![1]!);
  if (id === null || !isSessionId(id)) return fail(STATUS.badRequest, BAD_ID);
  if (!type.toLowerCase().startsWith(MULTIPART)) return fail(STATUS.badRequest, `upload: content-type must be ${MULTIPART}`);
  let files: File[];
  try {
    const form = await new Request("http://upload.invalid/", { method: "POST", headers: { "content-type": type }, body: new Blob([new Uint8Array(bytes)]) }).formData();
    files = form.getAll("files").filter((f): f is File => f instanceof File);
  } catch (err) {
    return fail(STATUS.badRequest, `upload: not valid multipart data (${(err as Error).name})`);
  }
  const r = await answerUpload(id, files);
  return Response.json(r.ok ? { ok: true } : { ok: false, error: r.error }, { status: r.status });
}
