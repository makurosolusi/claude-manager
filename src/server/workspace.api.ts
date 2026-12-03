import type { Database } from "bun:sqlite";
import { knownProjects } from "../claude/claude.projects.ts";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import type { ApiModule } from "./api.routes.ts";
import { pathOfId } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";
import { resolveRoot } from "./workspace.path.ts";
import { MAX_IMAGE_BYTES, MAX_UPLOAD_BYTES, saveIntoProject, stageImage } from "./workspace.upload.ts";

// /api/workspace/{roots,upload} (PLAN/workspace phase 1B). Same gate as manager chat writes: Host, Origin, token, device pairing.

const BASE = "/api/workspace";
const ROOTS = `${BASE}/roots`;
const UPLOAD = `${BASE}/upload`;
const DEFAULT_DIR = "uploads";
const HTTP_SERVER_ERROR = 500;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });

/** The folders the page may browse: the known projects, ids as /api/claude/projects shows them. */
function roots(db: Database): Response {
  return Response.json({ roots: knownProjects(db).map(({ cwd, name, path_display, manager }) => ({ id: cwd, name, path_display, manager })) });
}

/** `?root=<project id>` to the real folder; the id must be one of the known projects. */
function rootParam(db: Database, url: URL): string {
  const id = url.searchParams.get("root");
  if (!id) throw new CliError("root: expected a project id from GET /api/workspace/roots");
  const known = knownProjects(db);
  const hit = known.find((p) => p.cwd === id);
  if (!hit) throw new CliError("root: not a known project folder", 1, "not_found");
  return resolveRoot(pathOfId(hit.cwd), known.map((p) => pathOfId(p.cwd)));
}

async function upload(req: Request, db: Database, pathname: string, session: Parameters<ApiModule["write"]>[3], port: number): Promise<Response> {
  const url = new URL(req.url);
  const chat = url.searchParams.get("chat") === "1";
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === UPLOAD && req.method === "POST", raw: true, maxBytes: chat ? MAX_IMAGE_BYTES : MAX_UPLOAD_BYTES });
  if (!checked.ok) return checked.res;
  const bytes = checked.body as Uint8Array;
  try {
    if (chat) return Response.json({ id: stageImage(bytes) }, { status: 201 });
    const root = rootParam(db, url);
    const saved = saveIntoProject(root, url.searchParams.get("dir") || DEFAULT_DIR, url.searchParams.get("name") ?? "", bytes);
    return Response.json({ ...saved, bytes: bytes.byteLength }, { status: 201 });
  } catch (err) {
    if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
    console.error(`workspace: POST ${UPLOAD}: ${(err as Error).message}`);
    return fail(HTTP_SERVER_ERROR, `POST ${UPLOAD}: ${(err as Error).message}`);
  }
}

export const workspaceModule: ApiModule = {
  matches: (p) => clean(p) === ROOTS || clean(p) === UPLOAD,
  isWrite: (method, p) => method === "POST" && clean(p) === UPLOAD,
  read: (db, url) => (clean(url.pathname) === ROOTS ? roots(db) : fail(405, "method not allowed")),
  write: (req, db, pathname, session, port) => upload(req, db, pathname, session, port),
};
