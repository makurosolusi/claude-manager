import type { ApiModule } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { isPrivacy } from "./privacy.state.ts";
import { createProject, listFolders, openFolder, type GitDeps } from "./workspace.folders.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";

// GET /api/workspace/browse, POST /api/workspace/open and /create: Open folder… and New project… for a plain browser.
// They read and create folders on this computer, so only a loopback page with the token may call them (not a paired
// phone, not a read-only dashboard).

const BROWSE = "/api/workspace/browse";
const OPEN = "/api/workspace/open";
const CREATE = "/api/workspace/create";
const HTTP = { created: 201, badRequest: 400, forbidden: 403 } as const;
const LOCAL_ONLY = "Open and create folders on the computer that runs claude-manager";
/** Also the page's copy for code `privacy`. */
export const PRIVACY_ON = "Turn off privacy mode to open or create folders";

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const localOnly = () => fail(HTTP.forbidden, LOCAL_ONLY, { code: "local-only" });
/** Privacy mode hides machine details; every answer here would carry real paths (home, account name, recent folders). */
const privacy = () => fail(HTTP.forbidden, PRIVACY_ON, { code: "privacy" });

function browse(url: URL, req: Request | undefined, session: WriteSession | undefined, port: number | undefined): Response {
  const denied = checkRead(req, session);
  if (denied) return denied;
  if (!isLocal(req!.headers.get("origin"), url, port)) return localOnly();
  if (isPrivacy()) return privacy();
  try {
    return Response.json(listFolders(url.searchParams.get("path"), url.searchParams.get("hidden") === "1"));
  } catch (err) {
    return errorResponse(err, `GET ${BROWSE}`);
  }
}

async function write(req: Request, pathname: string, session: WriteSession, port: number, git: GitDeps): Promise<Response> {
  const path = clean(pathname);
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: path === OPEN || path === CREATE });
  if (!checked.ok) return checked.res;
  if (!isLocal(req.headers.get("origin"), new URL(req.url), port)) return localOnly();
  if (isPrivacy()) return privacy();
  const body = checked.body;
  if (!isObject(body)) return fail(HTTP.badRequest, "expected a JSON object");
  try {
    if (path === OPEN) {
      if (typeof body.path !== "string") return fail(HTTP.badRequest, "path: expected a string");
      return Response.json(openFolder(body.path));
    }
    if (typeof body.parent !== "string" || typeof body.name !== "string") return fail(HTTP.badRequest, "parent and name: expected strings");
    if (body.git !== undefined && typeof body.git !== "boolean") return fail(HTTP.badRequest, "git: expected a boolean");
    return Response.json(await createProject(body.parent, body.name, body.git ?? false, git), { status: HTTP.created });
  } catch (err) {
    return errorResponse(err, `POST ${path}`);
  }
}

/** The module, with git injectable for tests. */
export const makeOpenModule = (git: GitDeps = {}): ApiModule => ({
  matches: (p) => [BROWSE, OPEN, CREATE].includes(clean(p)),
  isWrite: (method, p) => method === "POST" && [OPEN, CREATE].includes(clean(p)),
  read: (_db, url, req, session, port) => (clean(url.pathname) === BROWSE ? browse(url, req, session, port) : fail(405, "method not allowed")),
  write: (req, _db, pathname, session, port) => write(req, pathname, session, port, git),
});

export const openModule: ApiModule = makeOpenModule();
