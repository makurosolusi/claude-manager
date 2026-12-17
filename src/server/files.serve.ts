import { rfc5987 } from "./browser.downloads.api.ts";
import { kindOf } from "./files.serve.mime.ts";

/** Text bigger than this is sent as a download unless the caller asks for a byte range (a preview asks for the first bytes only). */
export const TEXT_INLINE_MAX = 1024 * 1024;
const RANGE = /^bytes=(\d*)-(\d*)$/;
const HTTP = { ok: 200, partial: 206, unsatisfiable: 416 } as const;
// Everything served is data, never a page: no script, no framing. PDF is the one type whose viewer needs to load itself.
const CSP_DATA = "sandbox; default-src 'none'";
const CSP_PDF = "default-src 'none'; style-src 'unsafe-inline'; object-src 'self'";

/** The bytes a Range header asks for (end included), "bad" when none of the file satisfies it, null for no range (or one we do not do, such as several ranges). */
export function parseRange(header: string | null, size: number): { start: number; end: number } | "bad" | null {
  const m = header === null ? null : RANGE.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "bad";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  return start >= size || start > end ? "bad" : { start, end };
}

/** One file as a response: streamed from disk, Range for audio and video, inline only for the previewable types, nosniff always. `head` sends the headers alone. */
export function serveFile(req: Request, file: { real: string; size: number }, head: boolean): Response {
  const name = file.real.split(/[\\/]/).pop() ?? "file";
  const kind = kindOf(name);
  const range = parseRange(req.headers.get("range"), file.size);
  const tooBig = kind.text && range === null && file.size > TEXT_INLINE_MAX;
  const inline = kind.inline && !tooBig;
  const headers: Record<string, string> = {
    "Content-Type": kind.type,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${rfc5987(name)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": kind.type === "application/pdf" ? CSP_PDF : CSP_DATA,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  if (range === "bad") return new Response(null, { status: HTTP.unsatisfiable, headers: { ...headers, "Content-Range": `bytes */${file.size}` } });
  const [start, end] = range ? [range.start, range.end] : [0, file.size - 1];
  const length = file.size === 0 ? 0 : end - start + 1;
  headers["Content-Length"] = String(length);
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${file.size}`;
  const status = range ? HTTP.partial : HTTP.ok;
  if (head || length === 0) return new Response(null, { status, headers });
  return new Response(Bun.file(file.real).slice(start, end + 1), { status, headers });
}
