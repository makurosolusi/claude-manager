import type { Database } from "bun:sqlite";
import { join, relative } from "node:path";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { mintMedia, redeemMedia } from "./files.media.ts";
import { kindOf, openable, previewOf, type PreviewKind } from "./files.serve.mime.ts";
import { absolutePath, allowedRoots, resolveAllowed, type Root } from "./files.serve.roots.ts";
import { serveFile } from "./files.serve.ts";
import { fail } from "./policy.api.ts";
import { privatePath } from "./privacy.state.ts";
import { rootById } from "./workspace.api.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// GET|HEAD /api/files/serve?path=<absolute or ~/ path>  -> the file, streamed, with Range (files.serve.ts)
// GET      /api/files/exists?path=a&path=b[&root=<project id>] (up to 50) -> { files: { [path]: null | { real, dir, size, preview, project, rel } } } in one call
//          (`root`: a path that is not absolute or ~/ is read inside that project)
// POST     /api/files/media { path } -> { url, type, size }: a link an <audio> or <video> element plays from (files.media.ts)
// GET      /api/files/media/<token>  -> that file, in pieces; no page token, the link's token is the right to read
// Read only, owner's page only (token and same-origin like the workspace file routes; an agent's request is refused), and only
// inside the folders files.serve.roots.ts lists. HEAD is routed as a "write" only because the dashboard lets GET through alone.

const SERVE = "/api/files/serve";
const EXISTS = "/api/files/exists";
const MEDIA = "/api/files/media";
const EXISTS_MAX = 50;
const FORBIDDEN = 403;
const BAD_REQUEST = 400;
const NOT_FOUND = 404;
const AGENT_REFUSED = "Only the owner's page reads files through the dashboard; agents use their own tools.";
const PATH_WANTED = "path: expected an absolute path or one that starts with ~/";

const clean = (p: string) => p.replace(/\/+$/, "") || "/";

/** What the chat needs to know about one servable path. `project` is the project id (as /api/workspace/roots lists it) and `rel` the path inside it, both null outside a project. */
export type FileInfo = { real: string; dir: boolean; size: number; preview: PreviewKind | null; open: boolean; project: string | null; rel: string | null };

function info(r: Extract<Awaited<ReturnType<typeof resolveAllowed>>, { ok: true }>): FileInfo {
  const inProject = r.root.project;
  return {
    real: r.real, dir: r.dir, size: r.size, preview: r.dir ? null : previewOf(r.real), open: !r.dir && openable(r.real),
    project: inProject ? privatePath(r.root.raw) : null, rel: inProject ? relative(r.root.real, r.real) : null,
  };
}

async function exists(db: Database, url: URL, roots: Root[]): Promise<Response> {
  const paths = [...new Set(url.searchParams.getAll("path"))];
  if (!paths.length || paths.length > EXISTS_MAX) return fail(BAD_REQUEST, `path: send 1 to ${EXISTS_MAX} paths`);
  // `root=<project id>`: a path that is neither absolute nor ~/ is read as inside that project.
  const id = url.searchParams.get("root");
  let project: string | null = null;
  try {
    project = id ? rootById(db, id) : null;
  } catch (err) {
    return fail(NOT_FOUND, (err as Error).message);
  }
  const found = await Promise.all(paths.map(async (p) => {
    const r = await resolveAllowed(project && absolutePath(p) === null ? join(project, p) : p, roots, true);
    return [p, r.ok ? info(r) : null] as const;
  }));
  return Response.json({ files: Object.fromEntries(found) }, { headers: { "Cache-Control": "no-store" } });
}

async function answer(req: Request | undefined, db: Database, url: URL, session: WriteSession | undefined, head: boolean, rootsOf: (db: Database) => Promise<Root[]>): Promise<Response> {
  const denied = checkRead(req, session);
  if (denied) return denied;
  if (callerOfRequest(req!)?.agent) return fail(FORBIDDEN, AGENT_REFUSED); // checkRead refused a missing request above
  const roots = await rootsOf(db);
  if (clean(url.pathname) === EXISTS) return exists(db, url, roots);
  const path = url.searchParams.get("path");
  if (!path) return fail(BAD_REQUEST, PATH_WANTED);
  const r = await resolveAllowed(path, roots);
  return r.ok ? serveFile(req!, r, head) : fail(r.status, r.error);
}

/** POST: a media link for one audio or video file, under the same guard as the serve route. */
async function link(req: Request, db: Database, session: WriteSession, port: number, now: number, rootsOf: (db: Database) => Promise<Root[]>): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true });
  if (!checked.ok) return checked.res;
  if (callerOfRequest(req)?.agent) return fail(FORBIDDEN, AGENT_REFUSED);
  const path = (checked.body as { path?: unknown } | null)?.path;
  if (typeof path !== "string" || !path) return fail(BAD_REQUEST, PATH_WANTED);
  const r = await resolveAllowed(path, await rootsOf(db));
  if (!r.ok) return fail(r.status, r.error);
  const { type } = kindOf(r.real);
  if (!type.startsWith("audio/") && !type.startsWith("video/")) return fail(BAD_REQUEST, "path: not an audio or video file");
  return Response.json({ url: `${MEDIA}/${mintMedia(r.real, now)}`, type, size: r.size }, { headers: { "Cache-Control": "no-store" } });
}

/** The module; the folder list and the clock are injectable for tests. */
export function makeFilesServeModule(rootsOf: (db: Database) => Promise<Root[]> = allowedRoots, clock: () => number = Date.now): ApiModule {
  return {
    matches: (p) => [SERVE, EXISTS, MEDIA].includes(clean(p)) || p.startsWith(`${MEDIA}/`),
    isWrite: (method, p) => (method === "HEAD" && clean(p) === SERVE) || (method === "POST" && clean(p) === MEDIA),
    read: (db, url, req, session) => {
      // Before checkRead: a player sends no page token, the one in the path is what it may read with.
      if (url.pathname.startsWith(MEDIA)) return redeemMedia(url.pathname.slice(MEDIA.length + 1), clock(), () => rootsOf(db), req?.headers);
      return answer(req, db, url, session, false, rootsOf);
    },
    write: (req, db, pathname, session, port) =>
      req.method === "POST" && clean(pathname) === MEDIA ? link(req, db, session, port, clock(), rootsOf) : answer(req, db, new URL(req.url), session, true, rootsOf),
  };
}

export const filesServeModule: ApiModule = makeFilesServeModule();
