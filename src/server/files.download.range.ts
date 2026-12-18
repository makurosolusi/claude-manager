import { parseRange } from "./files.serve.ts";

// One file of a workspace download as a response that a browser can resume: Accept-Ranges, a validator (ETag and Last-Modified) and
// 206 / 416 for a Range request. The body is always a Bun.file slice, which Bun sends from disk without holding the file in memory.

const HTTP = { ok: 200, partial: 206, unsatisfiable: 416 } as const;

export interface DownloadFile { abs: string; size: number; mtimeMs: number }
/** The request headers that decide the byte range. */
export interface RangeAsk { range: string | null; ifRange: string | null }

/** The validators of a file as it is now: a strong ETag from its size and mtime, and its Last-Modified date. */
export function validators(f: DownloadFile): { etag: string; modified: string } {
  return { etag: `"${f.size.toString(16)}-${Math.floor(f.mtimeMs).toString(16)}"`, modified: new Date(f.mtimeMs).toUTCString() };
}

/** `ask` from a request's headers (none: a whole file). */
export const rangeAsk = (h?: Headers): RangeAsk => ({ range: h?.get("range") ?? null, ifRange: h?.get("if-range") ?? null });

/**
 * The whole file (200), the asked bytes (206) or a refusal (416, a range outside the file). A Range is ignored, so the whole file is sent,
 * when If-Range names a version of the file that is no longer there: the bytes the browser holds would not match the rest.
 */
export function fileResponse(f: DownloadFile, ask: RangeAsk, headers: Record<string, string>): Response {
  const { etag, modified } = validators(f);
  const base = { ...headers, "Accept-Ranges": "bytes", ETag: etag, "Last-Modified": modified };
  const same = ask.ifRange === null || ask.ifRange === etag || ask.ifRange === modified;
  const range = same ? parseRange(ask.range, f.size) : null;
  if (range === "bad") return new Response(null, { status: HTTP.unsatisfiable, headers: { ...base, "Content-Range": `bytes */${f.size}` } });
  const [start, end] = range ? [range.start, range.end] : [0, f.size - 1];
  const length = f.size === 0 ? 0 : end - start + 1;
  const out: Record<string, string> = { ...base, "Content-Length": String(length), ...(range ? { "Content-Range": `bytes ${start}-${end}/${f.size}` } : {}) };
  const status = range ? HTTP.partial : HTTP.ok;
  if (length === 0) return new Response(null, { status, headers: out });
  return new Response(Bun.file(f.abs).slice(start, end + 1), { status, headers: out });
}
