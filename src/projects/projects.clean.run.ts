import type { Database } from "bun:sqlite";
import { realpathSync } from "node:fs";
import { gitRoot } from "../claude/claude.paths.ts";
import { knownFolders } from "../claude/claude.projects.ts";
import { openDb } from "../db/db.schema.ts";
import { recordAutopilot } from "../policy/autopilot.record.ts";
import { readGit } from "../server/workspace.git.ts";
import { cleanProjectWorktrees, cleanSummary, type CleanResult } from "./projects.clean.ts";

// The cleanup as the host, the CLI and the sidebar button run it: on the repos of the owner's project list, idle judged by
// the folder and by the last chat recorded in it.

/** Main checkouts of the listed folders: a repo folder gives its top folder, a worktree gives its main checkout; others give nothing. */
export function reposOf(folders: readonly string[]): string[] {
  const repos = new Set<string>();
  for (const f of folders) {
    const facts = readGit(f);
    if (!facts) continue;
    if (facts.main) repos.add(gitRoot(f));
    else if (facts.repo) repos.add(facts.repo);
  }
  return [...repos];
}

const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } };

/** Last recorded chat per project folder, in ms. */
function lastChats(db: Database): Map<string, number> {
  const rows = db.query<{ cwd: string; ts: string }, []>(`SELECT project_cwd AS cwd, MAX(last_ts) AS ts FROM sessions WHERE project_cwd IS NOT NULL AND project_cwd != '' GROUP BY project_cwd`).all();
  const out = new Map<string, number>();
  for (const r of rows) { // by real path: a chat recorded under a symlink still counts for the folder
    const ms = Date.parse(r.ts);
    const k = real(r.cwd);
    if (Number.isFinite(ms) && ms > (out.get(k) ?? 0)) out.set(k, ms);
  }
  return out;
}

/** Cleans the worktrees of the project list. Never throws for a repo-level failure (logged by the cleaner). */
export async function cleanKnownProjects(opts: { dryRun?: boolean; now?: number; log?: (line: string) => void; db?: Database } = {}): Promise<CleanResult> {
  const db = opts.db ?? openDb();
  try {
    const chats = lastChats(db);
    return await cleanProjectWorktrees({ repos: reposOf(knownFolders(db)), dryRun: opts.dryRun, now: opts.now, log: opts.log, lastActive: (p) => chats.get(real(p)) ?? null });
  } finally {
    if (!opts.db) db.close();
  }
}

/** Host job, always on (it is safe by design: clean, merged, idle, never forced): puts a "Cleaned N worktrees" line in the autopilot log. Never throws. */
export async function cleanProjectsTick(log: (line: string) => void): Promise<void> {
  try {
    const r = await cleanKnownProjects({ log });
    const line = cleanSummary(r);
    if (line) await recordAutopilot("cleaned", null, line);
  } catch (err) {
    log(`projects clean failed: ${(err as Error).message}`);
  }
}
