import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { loadState } from "../host/host.state.ts";
import type { ClaudeProject } from "../server/claude.types.ts";
import { HttpError } from "../server/filter.params.ts";
import { pathEnv } from "../server/project.env.ts";
import { describeProject } from "../server/project.path.ts";
import { gitRoot } from "./claude.paths.ts";

// The projects the Claude settings page may show (PLAN/17 §5). `?project=` must match one exactly: the API is never a
// general file reader.

/** Most recent ingest cwds considered. */
export const MAX_RECENT_PROJECTS = 200;
const HTTP_NOT_FOUND = 404;
const SHOWN_KINDS = new Set(["project", "worktree"]);

const RECENT_CWDS_SQL = `SELECT project_cwd AS cwd FROM sessions WHERE project_cwd IS NOT NULL AND project_cwd != ''
  GROUP BY project_cwd ORDER BY MAX(last_ts) DESC LIMIT ?`;

/** Managers' cwds (from state.json, so it works with the host down), then recent ingest cwds that still exist and are real projects. */
export function knownProjects(db: Database): ClaudeProject[] {
  // HOME as app.paths reads it: os.homedir() can be cached at process start, and claudeDir() follows HOME.
  const env = { ...pathEnv(), home: process.env.HOME || homedir() };
  const seen = new Set<string>();
  const out: ClaudeProject[] = [];
  const add = (cwd: string, manager: boolean) => {
    if (seen.has(cwd)) return;
    seen.add(cwd);
    const { path_display, name } = describeProject(cwd, env);
    out.push({ cwd, path_display, name, manager, root: gitRoot(cwd) });
  };
  for (const m of loadState().managers) if (typeof m.cwd === "string" && m.cwd) add(m.cwd, true);
  const rows = db.query<{ cwd: string }, [number]>(RECENT_CWDS_SQL).all(MAX_RECENT_PROJECTS);
  for (const { cwd } of rows) if (SHOWN_KINDS.has(describeProject(cwd, env).kind) && existsSync(cwd)) add(cwd, false);
  return out;
}

/** `?project=`: null when absent; the matching project; else 404. */
export function projectParam(db: Database, url: URL): ClaudeProject | null {
  const cwd = url.searchParams.get("project");
  if (cwd === null || cwd === "") return null;
  const hit = knownProjects(db).find((p) => p.cwd === cwd);
  if (!hit) throw new HttpError(HTTP_NOT_FOUND, "unknown project: pick one from GET /api/claude/projects");
  return hit;
}
