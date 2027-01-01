// Compresses the API's larger JSON answers (docs/plans/fast-dashboard.md F9).

/** Smaller answers fit in a packet or two, so compressing them saves no time. */
export const GZIP_MIN_BYTES = 2048;

/**
 * Answers that carry a token, a pairing code, a key or a secret are never compressed: the size of a compressed answer can
 * give away what is in it. Each path also covers everything under it.
 */
export const SECRET_PATHS: readonly string[] = [
  "/api/session", // the write token
  "/api/devices/pair", // the device token (cookie)
  "/api/devices/pair-code", // a pairing code and its link
  "/api/telegram", // the pairing link and code
  "/api/peers/invite", // an invite link
  "/api/claude/auth", // the sign-in address
  "/api/workspace/files/dl", // a download link with its token
  "/api/workspace/files/text", // a file's content, which may be a .env or a key
  "/api/workspace/files/raw",
  "/api/workspace/changes/diff", // lines of a changed file, which may be the same
  "/api/browser/video/stream", // the stream's key
  "/api/files/media", // a media link with its token
];

/** Any of these on an answer means its body or headers must go out as they are. */
const KEEP_HEADERS = ["content-encoding", "content-range", "content-disposition", "set-cookie"];
/** Statuses without a body of their own, or with a part of one. */
const KEEP_STATUS = [204, 206, 304];
const JSON_TYPE = /^application\/json\s*(;|$)/i;

const carriesSecret = (path: string) => SECRET_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

/** True when the client lists gzip and did not refuse it with q=0. */
const offersGzip = (req: Request) =>
  (req.headers.get("accept-encoding") ?? "").split(",").some((part) => {
    const [name, ...params] = part.split(";").map((s) => s.trim().toLowerCase());
    return name === "gzip" && !params.some((p) => /^q=0(\.0*)?$/.test(p));
  });

function mayCompress(req: Request, res: Response): boolean {
  if (req.method === "HEAD" || req.headers.has("range") || !res.body) return false;
  if (KEEP_STATUS.includes(res.status) || KEEP_HEADERS.some((h) => res.headers.has(h))) return false;
  if (!JSON_TYPE.test(res.headers.get("content-type") ?? "")) return false; // event streams and line streams are other types
  const path = new URL(req.url).pathname;
  return path.startsWith("/api/") && !carriesSecret(path);
}

/** `res`, gzipped when it is a JSON API answer over GZIP_MIN_BYTES that holds no secret and the client offers gzip. */
export async function gzipJson(req: Request, res: Response): Promise<Response> {
  if (!mayCompress(req, res)) return res;
  const body = new Uint8Array(await res.arrayBuffer());
  const headers = new Headers(res.headers);
  headers.delete("content-length"); // Bun sets it from the bytes actually sent
  const init = { status: res.status, statusText: res.statusText, headers };
  if (body.byteLength <= GZIP_MIN_BYTES) return new Response(body, init);
  headers.append("vary", "Accept-Encoding");
  if (!offersGzip(req)) return new Response(body, init);
  headers.set("content-encoding", "gzip");
  return new Response(Bun.gzipSync(body), init);
}
