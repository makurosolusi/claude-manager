import type { Database } from "bun:sqlite";
import { knownFolders } from "../claude/claude.projects.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { safeRealpath } from "../host/fs.safe.ts";
import { projectKeyOf, projectRootOf } from "../host/pins.ts";
import { projectLabel } from "../host/session.name.ts";
import { memoryKey } from "../memory/memory.index.ts";
import { memorySearch, type Hit } from "../memory/memory.search.ts";
import { isHidden } from "../projects/projects.hidden.ts";
import { SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, SEARCH_MAX_CHARS } from "../search/search.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { pageKey } from "./brain.keys.ts";
import { maskPaths, pathOfId, privatePath } from "./privacy.state.ts";
import { refuseAgent } from "./terminal.api.ts";
import { rootById } from "./workspace.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { checkRead } from "./write.guard.ts";

// GET /api/memory/search: notes, tasks and project documents by any wording that shares words. Chats stay with /api/search: their
// words are never asked for here. The owner's page and his paired devices only, never an agent, so his private projects are searched
// too; hidden ones are left out.

const BASE = "/api/memory/search";
const BAD_REQUEST = 400;
const NOT_ALLOWED = 405;

export interface MemoryHit extends Hit {
  projectName: string;
  /** The page key of the project whose brain holds a note; none for a note of all projects. */
  key?: string;
  /** The Workspace's id of the project, when its root is one the page can open. */
  root?: string;
}
export interface MemoryPage { hits: MemoryHit[]; reading?: true }

const clean = (p: string) => p.replace(/\/+$/, "") || "/";

/** The project roots that may be searched, among `folders`: one per project, none that is hidden. */
function searchable(folders: readonly string[]): string[] {
  const hidden = loadConfigSync().hiddenProjects ?? [];
  const out = new Map<string, string>();
  for (const folder of folders) {
    const root = projectRootOf(folder);
    if (isHidden(folder, hidden) || isHidden(root, hidden)) continue;
    const key = memoryKey(root);
    if (!out.has(key)) out.set(key, root);
  }
  return [...out.values()];
}

/** `p` with its symlinks followed, without ever blocking the dashboard; one that cannot be looked up (gone, slow) stays as given. */
async function realOrGiven(p: string): Promise<string> {
  const r = await safeRealpath(p);
  return r.ok ? r.value : p;
}

async function search(db: Database, url: URL): Promise<Response> {
  const q = (url.searchParams.get("q") ?? "").slice(0, SEARCH_MAX_CHARS);
  const limit = Number(url.searchParams.get("limit") ?? SEARCH_LIMIT_DEFAULT);
  if (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_LIMIT_MAX) return fail(BAD_REQUEST, `limit: use 1-${SEARCH_LIMIT_MAX}`);
  const project = url.searchParams.get("project");
  const known = knownFolders(db);
  // Notes and documents are filed under the folder as recorded, not the real one `rootById` returns: that call only checks the id.
  if (project) rootById(db, project);
  const projects = searchable(project ? [pathOfId(project)] : known);
  const found = memorySearch({ query: q, projects, chats: false, limit });
  const openable = new Map(await Promise.all(known.map(async (f) => [await realOrGiven(f), f] as const)));
  const hits = await Promise.all(found.hits.map(async (h): Promise<MemoryHit> => {
    const open = h.project ? openable.get(await realOrGiven(h.project)) : undefined;
    return {
      ...h,
      text: maskPaths(h.text),
      ...(h.title !== undefined ? { title: maskPaths(h.title) } : {}),
      project: h.project && privatePath(h.project),
      projectName: h.project ? projectLabel(h.project) : "",
      ...(h.project ? { key: pageKey(projectKeyOf(h.project)) } : {}),
      ...(open ? { root: privatePath(open) } : {}),
    };
  }));
  const page: MemoryPage = { hits, ...(found.reading ? { reading: true as const } : {}) };
  return Response.json(page);
}

export const memoryModule: ApiModule = {
  matches: (p) => clean(p) === BASE,
  isWrite: () => false,
  async read(db, url, req, session) {
    const refused = refuseAgent(req) ?? checkRead(req, session);
    if (refused) return refused;
    try {
      return await search(db, url);
    } catch (err) {
      return errorResponse(err, `GET ${BASE}`);
    }
  },
  write: async () => fail(NOT_ALLOWED, "method not allowed"),
};
