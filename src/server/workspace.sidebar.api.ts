import { mkdirSync } from "node:fs";
import { knownProjects } from "../claude/claude.projects.ts";
import { appDir } from "../app.paths.ts";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { pathOfId, privatePath } from "./privacy.state.ts";
import { gitChips, MAX_CHIP_PATHS, type GitChip } from "./workspace.git.ts";
import { SIDEBAR_MAX_BYTES } from "./workspace.sidebar.types.ts";
import { loadSidebar, parseDoc, saveSidebar, StaleSidebarError, type SidebarDoc } from "./workspace.sidebar.store.ts";
import { checkWrite } from "./write.guard.ts";

// GET/PUT /api/workspace/sidebar: the projects sidebar's groups, project and chat order, pins and last-seen times, with an etag (If-Match on
// PUT). Writes are the owner's only: an agent's in-process request is refused. GET /api/workspace/git: branch chips of the
// known projects. Privacy mode masks every project path; group names and chat ids are no paths and show as they are.

export const SIDEBAR_PATH = "/api/workspace/sidebar";
export const GIT_PATH = "/api/workspace/git";
const STATUS = { badRequest: 400, forbidden: 403, stale: 412, noEtag: 428, internal: 500 } as const;
const NO_STORE = { "Cache-Control": "no-store" };

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

/** GET and PUT answer: the document as the page sees it, and the etag to send back as If-Match. */
export interface SidebarView { doc: SidebarDoc; etag: string }
/** GET /api/workspace/git answer: a chip per project id (null = not a git folder). */
export interface GitView { chips: Record<string, GitChip | null> }

/** Every project key of the document passed through `map` (real path → page id, or back). */
export function mapKeys(doc: SidebarDoc, map: (key: string) => string): SidebarDoc {
  return {
    ...doc,
    order: doc.order.map(map),
    pins: doc.pins.map(map),
    hidden: doc.hidden.map(map),
    removed: doc.removed.map(map),
    alias: Object.fromEntries(Object.entries(doc.alias).map(([k, n]) => [map(k), n])),
    member: Object.fromEntries(Object.entries(doc.member).map(([k, g]) => [map(k), g])),
    chatOrder: Object.fromEntries(Object.entries(doc.chatOrder).map(([k, list]) => [map(k), list])),
  };
}

const view = (doc: SidebarDoc, etag: string) => Response.json({ doc: mapKeys(doc, privatePath), etag } satisfies SidebarView, { headers: { ...NO_STORE, ETag: `"${etag}"` } });
const unquote = (s: string) => s.replace(/^W\//, "").replace(/^"|"$/g, "");

async function put(req: Request, session: Parameters<ApiModule["write"]>[3], port: number): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: true, maxBytes: SIDEBAR_MAX_BYTES });
  if (!checked.ok) return checked.res;
  if (callerOfRequest(req)?.agent) return fail(STATUS.forbidden, "Only the owner arranges the Workspace sidebar; an agent may not change it");
  const ifMatch = req.headers.get("if-match");
  if (ifMatch === null) return fail(STATUS.noEtag, "If-Match header is required: send the etag of your last GET");
  try {
    const doc = mapKeys(parseDoc(checked.body), pathOfId);
    mkdirSync(appDir(), { recursive: true });
    return view(doc, saveSidebar(doc, unquote(ifMatch)));
  } catch (err) {
    if (err instanceof StaleSidebarError) return fail(STATUS.stale, err.message);
    if (err instanceof CliError) return fail(REASON_STATUS[err.reason], err.message);
    console.error(`workspace: PUT ${SIDEBAR_PATH}: ${(err as Error).message}`);
    return fail(STATUS.internal, `PUT ${SIDEBAR_PATH}: ${(err as Error).message}`);
  }
}

export const sidebarModule: ApiModule = {
  matches: (p) => [SIDEBAR_PATH, GIT_PATH].includes(clean(p)),
  isWrite: (method, p) => method === "PUT" && clean(p) === SIDEBAR_PATH,
  read: async (db, url) => {
    if (clean(url.pathname) === SIDEBAR_PATH) {
      const { doc, etag } = loadSidebar();
      return view(doc, etag);
    }
    const ids = knownProjects(db).map((p) => p.cwd).slice(0, MAX_CHIP_PATHS);
    const chips = await gitChips(ids.map(pathOfId), url.searchParams.get("fresh") === "1");
    const out = Object.fromEntries(ids.map((id) => {
      const c = chips.get(pathOfId(id)) ?? null;
      return [id, c && { ...c, repo: c.repo && privatePath(c.repo) }];
    }));
    return Response.json({ chips: out } satisfies GitView, { headers: NO_STORE });
  },
  write: (req, _db, _pathname, session, port) => put(req, session, port),
};
