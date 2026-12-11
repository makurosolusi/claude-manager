import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { loadState } from "../host/host.state.ts";
import type { ClaudeProject } from "../server/claude.types.ts";
import { HttpError } from "../server/filter.params.ts";
import { pathOfId, privatePath } from "../server/privacy.state.ts";
import { pathEnv } from "../server/project.env.ts";
import { describeProject } from "../server/project.path.ts";
import { gitRoot } from "./claude.paths.ts";
import { loadSidebar } from "../server/workspace.sidebar.store.ts";
import { openedFolders } from "./projects.opened.ts";

// The projects the Claude settings page may show (PLAN/17 §5). `?project=` must match one exactly: the API is never a
// general file reader.

/** Most recent ingest cwds considered. */
export const MAX_RECENT_PROJECTS = 200;
/** How long the known cwd set is reused; every tab fetch calls projectParam. */
export const PROJECTS_CACHE_MS = 5000;
const HTTP_NOT_FOUND = 404;
const SHOWN_KINDS = new Set(["project", "worktree"]);

const RECENT_CWDS_SQL = `SELECT project_cwd AS cwd FROM sessions WHERE project_cwd IS NOT NULL AND project_cwd != ''
  GROUP BY project_cwd ORDER BY MAX(last_ts) DESC LIMIT ?`;

interface KnownCwd { cwd: string; manager: boolean }
// ponytail: one entry per db handle, 5 s TTL; a manager started in the last 5 s 404s until it expires.
const cache = new WeakMap<Database, { at: number; home: string; list: KnownCwd[] }>();

// HOME as app.paths reads it: os.homedir() can be cached at process start, and claudeDir() follows HOME.
const homeDir = () => process.env.HOME || homedir();

/** Managers' cwds from state.json; a broken file only drops them (the host owns recovery, so it is never moved aside here). */
function managerCwds(): string[] {
  try {
    return loadState().managers.flatMap((m) => (typeof m.cwd === "string" && m.cwd ? [m.cwd] : []));
  } catch (err) {
    console.warn(`dashboard: claude projects: managers left out: ${(err as Error).message}`);
    return [];
  }
}

/** Managers first, then recent ingest cwds that still exist and are real projects; HOME itself is never a project. */
function recentCwds(db: Database): KnownCwd[] {
  const home = homeDir();
  const hit = cache.get(db);
  if (hit && hit.home === home && Date.now() - hit.at < PROJECTS_CACHE_MS) return hit.list;
  const env = { ...pathEnv(), home };
  const seen = new Set<string>([home]);
  const list: KnownCwd[] = [];
  const add = (cwd: string, manager: boolean) => {
    if (seen.has(cwd)) return;
    seen.add(cwd);
    list.push({ cwd, manager });
  };
  for (const cwd of managerCwds()) add(cwd, true);
  const rows = db.query<{ cwd: string }, [number]>(RECENT_CWDS_SQL).all(MAX_RECENT_PROJECTS);
  for (const { cwd } of rows) if (SHOWN_KINDS.has(describeProject(cwd, env).kind) && existsSync(cwd)) add(cwd, false);
  cache.set(db, { at: Date.now(), home, list });
  return list;
}

/** The cached list plus the folders opened with Open Folder (read each time, so a new one shows at once); HOME never. */
function knownCwds(db: Database): KnownCwd[] {
  const list = recentCwds(db);
  const seen = new Set<string>([homeDir(), ...list.map((k) => k.cwd)]);
  const opened = openedFolders().filter((f) => !seen.has(f.path) && existsSync(f.path)).map((f) => ({ cwd: f.path, manager: false }));
  return opened.length ? [...list, ...opened] : list;
}

function toProject({ cwd, manager }: KnownCwd): ClaudeProject {
  const { path_display, name } = describeProject(cwd, { ...pathEnv(), home: homeDir() });
  return { cwd, path_display, name, manager, root: gitRoot(cwd) };
}

/** GET /api/claude/projects. */
export const knownProjects = (db: Database): ClaudeProject[] => {
  // Projects the owner removed from the Workspace leave every list built from here; `?project=` still resolves them (old links, running chats).
  const removed = new Set(loadSidebar().doc.removed);
  return knownCwds(db).filter((k) => !removed.has(k.cwd)).map(toProject).map((p) => ({ ...p, cwd: privatePath(p.cwd), path_display: privatePath(p.path_display), root: p.root && privatePath(p.root) }));
};

/** Real folders of the project list (not masked, minus those removed from the Workspace), for jobs that act on them such as the worktree cleanup. */
export const knownFolders = (db: Database): string[] => {
  const removed = new Set(loadSidebar().doc.removed);
  return knownCwds(db).map((k) => k.cwd).filter((cwd) => !removed.has(cwd));
};

/** `?project=`: null when absent; the matching project (git root computed only for it); else 404. */
export function projectParam(db: Database, url: URL): ClaudeProject | null {
  const cwd = url.searchParams.get("project");
  if (cwd === null || cwd === "") return null;
  const hit = knownCwds(db).find((p) => p.cwd === pathOfId(cwd));
  if (!hit) throw new HttpError(HTTP_NOT_FOUND, "unknown project: pick one from GET /api/claude/projects");
  return toProject(hit);
}
