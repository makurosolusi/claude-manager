import { pickEncoding, SUFFIX, type AppFiles } from "./app.assets.ts";

// Serves a library bundle (Monaco, the notes editor) packed and kept by the browser. Unlike the dashboard's files, some of its
// names are fixed while their content changes between versions, so the ETag comes from the content, never from the name.

// Bundle file names are flat: entries, `[name]-[hash]` chunks and assets. Anything else is a 404, never a path lookup.
const SAFE_NAME = /^[\w-]+(\.[\w-]+)*$/;
const HASHED = /-[a-z0-9]{8}\./;
const ONE_YEAR_SECONDS = 31_536_000;

/** If-None-Match compares weakly (RFC 9110 13.1.2): `W/` is ignored, the header may list several tags, `*` matches any. */
function matches(header: string | null, etag: string): boolean {
  return (header ?? "").split(",").some((part) => {
    const tag = part.trim().replace(/^W\//, "");
    return tag === "*" || tag === etag;
  });
}

/** A handler for the files `read` gives, under `prefix`. */
export function libraryHandler(prefix: string, read: AppFiles["read"]) {
  // A file source never changes while the process runs, so each file and encoding is hashed once.
  const etags = new Map<string, string>();
  return async (req: Request): Promise<Response> => {
    const name = new URL(req.url).pathname.slice(prefix.length);
    const encoding = pickEncoding(req.headers.get("accept-encoding"));
    const body = SAFE_NAME.test(name) ? await read(name, encoding) : undefined;
    if (!body) return new Response("Not found", { status: 404 });
    const suffix = encoding ? SUFFIX[encoding] : "";
    let etag = etags.get(name + suffix);
    if (!etag) etags.set(name + suffix, (etag = `"${Bun.hash(body).toString(16)}${suffix}"`));
    // Entry names are fixed (no hash), so revalidate; hashed chunks and assets never change for a given build.
    const headers = new Headers({ "cache-control": HASHED.test(name) ? `public, max-age=${ONE_YEAR_SECONDS}, immutable` : "no-cache", vary: "Accept-Encoding", etag });
    if (matches(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
    headers.set("content-type", Bun.file(name).type);
    if (encoding) headers.set("content-encoding", encoding);
    return new Response(body, { headers });
  };
}
