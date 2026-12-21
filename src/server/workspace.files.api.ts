import type { Database } from "bun:sqlite";
import type { ApiModule } from "./api.routes.ts";
import { announceStart, DOWNLOAD_TTL_MS, mintDownload, redeemDownload } from "./files.download.ts";
import { chmodPath, dirSize, fileInfo, parseMode } from "./files.info.ts";
import { copyItem, type CopyOp } from "./workspace.files.copy.ts";
import { searchFiles } from "./workspace.files.search.ts";
import { applyOp,listDir, rawFile, readText, writeText, type FileOp } from "./workspace.files.ts";
import { defaultCaller, errorResponse, fail, withMarks, type HostCaller } from "./workspace.http.ts";
import { rootById, rootParam } from "./workspace.api.ts";
import { createAutosaveMarks } from "./workspace.autosave.marks.ts";
import { refuseAgent } from "./terminal.api.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// /api/workspace/files/{tree,text,raw,ops} (PLAN/workspace.phase2 routes 1-5). GETs need the token (checkRead), writes the full
// write gate; every write is bracketed by best-effort Undo marks (a host that is down never blocks a save).

const ROUTE = /^\/api\/workspace\/files\/(tree|text|raw|ops|dl|info|size|chmod|search)$/;
/** GET of a minted download: the unguessable token in the path is the credential (a Finder drag or the download manager sends no header). */
const DL_PATH = "/api/workspace/files/dl/";
const DL_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const HTTP = { ok: 200, created: 201, badRequest: 400, forbidden: 403 } as const;
const RAW_HEADERS = { "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'", "Cache-Control": "no-store" };

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const kindOf = (p: string) => ROUTE.exec(clean(p))?.[1];
const dlToken = (p: string) => (p.startsWith(DL_PATH) ? p.slice(DL_PATH.length) : undefined);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (url: URL, key: string) => url.searchParams.get(key) ?? "";
/** RFC 5987 file name: encodeURIComponent plus the characters it leaves that the grammar does not allow. */
const encodeName = (n: string) => encodeURIComponent(n).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function raw(root: string, path: string): Response {
  const { file, name, image } = rawFile(root, path);
  if (image) return new Response(file, { headers: { ...RAW_HEADERS, "Content-Type": image.mediaType } });
  return new Response(file, { headers: { ...RAW_HEADERS, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeName(name)}` } });
}

/** JSON of an async answer, with errors mapped like the sync routes (a rejected promise is not caught by the caller's try). */
const json = (p: Promise<unknown>, what: string): Promise<Response> =>
  p.then((v) => Response.json(v, { headers: { "Cache-Control": "no-store" } }), (err) => errorResponse(err, what));

/** The download for a token; the log line and any error name the route kind, never the token. */
function redeemSafely(db: Database, token: string, headers?: Headers): Response {
  try {
    return redeemDownload(token, Date.now(), (id) => rootById(db, id), headers);
  } catch (err) {
    return errorResponse(err, "GET files/dl");
  }
}

function parseOp(body: unknown): FileOp | CopyOp {
  if (!isObject(body)) throw new TypeError("expected a JSON object");
  const need = (k: string) => {
    if (typeof body[k] !== "string") throw new TypeError(`${k}: expected a string`);
    return body[k] as string;
  };
  switch (body.op) {
    case "mkdir": return { op: "mkdir", path: need("path") };
    case "create": return { op: "create", path: need("path"), ...(body.text === undefined ? {} : { text: need("text") }) };
    case "copy": return { op: "copy", from: need("from"), dir: need("dir") };
    case "rename": return { op: "rename", from: need("from"), to: need("to") };
    case "delete": return { op: "delete", path: need("path"), confirm: body.confirm === true };
    default: throw new TypeError("op: use mkdir, create, copy, rename or delete");
  }
}

async function write(req: Request, db: Database, pathname: string, session: WriteSession, port: number, call: HostCaller, autosave: ReturnType<typeof createAutosaveMarks>): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true, maxBytes: MAX_BODY_BYTES });
  if (!checked.ok) return checked.res;
  const url = new URL(req.url);
  try {
    const root = rootParam(db, url);
    if (kindOf(pathname) === "dl") {
      const path = isObject(checked.body) ? checked.body.path : undefined;
      if (typeof path !== "string") return fail(HTTP.badRequest, "files/dl: path: expected a string");
      const { token, name, kind, filename, estimate } = mintDownload(root, path, Date.now(), url.searchParams.get("root")!);
      return Response.json({ url: `${DL_PATH}${token}`, name, kind, filename, estimate, expiresInMs: DOWNLOAD_TTL_MS }, { headers: { "Cache-Control": "no-store" } });
    }
    if (kindOf(pathname) === "chmod") {
      const agent = refuseAgent(req); // permissions are the owner's: an agent has its own tools
      if (agent) return agent;
      const path = isObject(checked.body) ? checked.body.path : undefined;
      if (typeof path !== "string") return fail(HTTP.badRequest, "files/chmod: path: expected a string");
      const mode = parseMode(isObject(checked.body) ? checked.body.mode : undefined);
      return json(chmodPath(root, path, mode), `${req.method} ${pathname}`); // permission bits are not content: no Undo mark
    }
    if (kindOf(pathname) === "text") {
      const path = str(url, "path");
      const match = req.headers.get("if-match")?.replace(/^W\//, "").replace(/^"|"$/g, "");
      if (!match) return fail(HTTP.badRequest, "If-Match: send the etag you read, or * to overwrite");
      const text = isObject(checked.body) ? checked.body.text : undefined;
      const { value, tracked } = await autosave.run(root, `Edit ${path}`, req.headers.get("x-cm-autosave"), () => writeText(root, path, text, match));
      return Response.json({ ...value, tracked }, { headers: { ETag: `"${value.etag}"` } });
    }
    let op: FileOp | CopyOp;
    try {
      op = parseOp(checked.body);
    } catch (err) {
      return fail(HTTP.badRequest, `files/ops: ${(err as Error).message}`);
    }
    const { value, tracked } = await withMarks(call, root, `${op.op} ${"path" in op ? op.path : op.from}`, () => (op.op === "copy" ? copyItem(root, op) : applyOp(root, op)));
    return Response.json({ path: value.path, tracked }, { status: value.created ? HTTP.created : HTTP.ok });
  } catch (err) {
    return errorResponse(err, `${req.method} ${pathname}`);
  }
}

const flushers = new Set<() => Promise<void>>();
/** Closes the open autosave marks of every files module (called when the dashboard stops). */
export const flushAutosaveMarks = (): Promise<void> => Promise.all([...flushers].map((f) => f())).then(() => undefined);

/** The module, with the host caller (used for the Undo marks) injectable for tests. */
export function makeFilesModule(call: HostCaller, afterMs?: number): ApiModule {
  const autosave = createAutosaveMarks(call, afterMs);
  flushers.add(autosave.flush);
  return {
    matches: (p) => ROUTE.test(clean(p)) || DL_TOKEN.test(dlToken(p) ?? ""),
    isWrite: (method, p) => (method === "PUT" && kindOf(p) === "text") || (method === "POST" && ["ops", "dl", "chmod"].includes(kindOf(p) ?? "")),
    read(db, url, req, session) {
      const token = dlToken(url.pathname);
      if (token !== undefined) return announceStart(redeemSafely(db, token, req?.headers),url.searchParams.get("t"));
      const denied = checkRead(req, session);
      if (denied) return denied;
      try {
        const root = rootParam(db, url);
        const path = str(url, "path");
        switch (kindOf(url.pathname)) {
          case "tree": {
            const limit = url.searchParams.get("limit");
            return Response.json(listDir(root, str(url, "dir"), url.searchParams.get("cursor"), limit === null ? null : Number(limit)));
          }
          case "search": return Response.json(searchFiles(root, str(url, "q"), str(url, "dir")), { headers: { "Cache-Control": "no-store" } });
          case "text": {
            const out = readText(root, path);
            return Response.json(out, { headers: { ETag: `"${out.etag}"`, "Cache-Control": "no-store" } });
          }
          case "info": return json(fileInfo(root, path), `GET ${url.pathname}`);
          case "size": return json(dirSize(root, path), `GET ${url.pathname}`);
          default: return raw(root, path);
        }
      } catch (err) {
        return errorResponse(err, `GET ${url.pathname}`);
      }
    },
    write: (req, db, p, session, port) => write(req, db, p, session, port, call, autosave),
  };
}

export const filesModule: ApiModule = makeFilesModule(defaultCaller);
