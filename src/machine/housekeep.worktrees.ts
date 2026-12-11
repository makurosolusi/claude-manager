import { hidden } from "./process.group.ts";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

// Agent worktrees (`<repo>/.claude/worktrees/agent-*`) that nobody touched for a while. Git itself decides what is safe:
// plain `worktree remove` and `branch -d` (no --force) refuse dirty, locked (a running agent holds the lock) and unmerged work.

export const WORKTREE_MIN_AGE_MS = 3 * 24 * 60 * 60_000;
export const MAX_REPOS = 50;
const AGENT_DIR = /^agent-/;

/** `kept` counts every worktree left alone; `keptIgnored` is the part kept only because it holds gitignored files (.env, build output) that removal would delete. */
export interface WorktreeResult { removed: number; kept: number; bytes: number; branches: number; keptIgnored: number }

interface Git { code: number; out: string }
function git(cwd: string, args: string[]): Git {
  const p = Bun.spawnSync(["git", "--no-optional-locks", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", ...hidden() });
  return { code: p.exitCode ?? 1, out: `${p.stdout.toString()}${p.stderr.toString()}`.trim() };
}

const mtime = (p: string): number => { try { return statSync(p).mtimeMs; } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0; throw err; } };

/** The worktree's admin dir inside the repo (`<repo>/.git/worktrees/<id>`), read from its `.git` file; null when it can't be told. */
export function adminDir(wt: string): string | null {
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(wt, ".git"), "utf8"));
    return m ? resolve(wt, m[1]!.trim()) : null;
  } catch {
    return null; // no/unreadable .git file: not a linked worktree, so it is kept (reported as kept)
  }
}

/** Newest sign of life: the folder itself, plus the HEAD/index of the worktree (a commit or stage touches those). */
export function lastTouch(wt: string, admin: string): number {
  return Math.max(mtime(wt), mtime(join(admin, "HEAD")), mtime(join(admin, "index")), mtime(join(admin, "locked")));
}

/** True when the worktree holds gitignored files other than dependency folders: `worktree remove` deletes them without asking. */
function hasIgnoredFiles(wt: string): boolean {
  const st = git(wt, ["status", "--porcelain", "--ignored"]);
  if (st.code !== 0) return true; // can't tell: keep
  return st.out.split("\n").some((l) => l.startsWith("!! ") && !l.slice(3).split("/").includes("node_modules"));
}

const sizeBytes = (p: string): number => {
  const p2 = Bun.spawnSync(["du", "-sk", p], { stdout: "pipe", stderr: "ignore", ...hidden() });
  return (Number.parseInt(p2.stdout.toString(), 10) || 0) * 1024;
};

/** Removes the old, clean, unlocked agent worktrees of `repo`; with `dryRun` only counts those git would accept. */
function cleanRepo(repo: string, nowMs: number, dryRun: boolean, into: WorktreeResult): void {
  const base = join(repo, ".claude", "worktrees");
  if (!existsSync(base)) return;
  let touchedRepo = false;
  for (const name of readdirSync(base).filter((n) => AGENT_DIR.test(n))) {
    const wt = join(base, name);
    const admin = adminDir(wt);
    if (!admin || nowMs - lastTouch(wt, admin) < WORKTREE_MIN_AGE_MS) { into.kept++; continue; }
    const branch = git(wt, ["rev-parse", "--abbrev-ref", "HEAD"]);
    // Unmerged work stays visible as a worktree: keep it unless its branch (or detached commit) is already in the repo's HEAD.
    const tip = branch.out === "HEAD" ? git(wt, ["rev-parse", "HEAD"]).out : branch.out;
    if (branch.code !== 0 || git(repo, ["merge-base", "--is-ancestor", tip, "HEAD"]).code !== 0) { into.kept++; continue; }
    if (hasIgnoredFiles(wt)) { into.kept++; into.keptIgnored++; continue; }
    const bytes = sizeBytes(wt);
    if (dryRun) {
      const clean = git(wt, ["status", "--porcelain"]);
      if (clean.code === 0 && !clean.out && !existsSync(join(admin, "locked"))) { into.removed++; into.bytes += bytes; } else into.kept++;
      continue;
    }
    const rm = git(repo, ["worktree", "remove", wt]);
    if (rm.code !== 0) { into.kept++; continue; } // git refused: dirty or locked, which is the point
    into.removed++;
    into.bytes += bytes;
    touchedRepo = true;
    if (branch.code === 0 && branch.out && branch.out !== "HEAD" && git(repo, ["branch", "-d", branch.out]).code === 0) into.branches++;
  }
  if (touchedRepo) git(repo, ["worktree", "prune"]);
}

/** Cleans the agent worktrees of up to MAX_REPOS repos. Never throws: a failing repo is logged with its path and counted as nothing. */
export function cleanWorktrees(repos: string[], nowMs: number, dryRun: boolean): WorktreeResult {
  const out: WorktreeResult = { removed: 0, kept: 0, bytes: 0, branches: 0, keptIgnored: 0 };
  for (const repo of [...new Set(repos)].slice(0, MAX_REPOS)) {
    try {
      cleanRepo(repo, nowMs, dryRun, out);
    } catch (err) {
      console.error(`housekeep: agent worktrees of ${repo} skipped: ${(err as Error).message}`);
    }
  }
  return out;
}
