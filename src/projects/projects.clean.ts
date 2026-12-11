import { existsSync } from "node:fs";
import { hidden } from "../machine/process.group.ts";
import { adminDir, lastTouch } from "../machine/housekeep.worktrees.ts";
import { checkRemovable } from "../server/workspace.worktree.ts";
import { classifyProject, type ProjectClass } from "./projects.classify.ts";
import { worktreeMerged } from "./projects.merged.ts";

// Cleanup of git worktrees the owner no longer needs, for the repos in the project list only. Safe by construction: git is
// never forced (plain `worktree remove`, `branch -d`), and a worktree must be clean, merged and idle first.

export const WORKTREE_IDLE_MS = 3 * 86_400_000;
/** Claude Code manages its own `<repo>/.claude/worktrees/*`; machine/housekeep.worktrees.ts has the rules for those, so they are left alone here. */
const CLAUDE_OWN = /[\\/]\.claude[\\/]worktrees[\\/]/;
const MAX_REPOS = 200;
const GIT_TIMEOUT_MS = 30_000;

export interface CleanResult { dryRun: boolean; pruned: number; removed: string[]; branches: string[]; kept: number }
export interface CleanOptions { repos: readonly string[]; now?: number; dryRun?: boolean; log?: (line: string) => void; /** Last time a chat ran in the folder (ms), if known. */ lastActive?: (path: string) => number | null }

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(["git", "--no-optional-locks", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", ...hidden() });
  const timer = setTimeout(() => p.kill(), GIT_TIMEOUT_MS);
  try {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out: out.trim(), err: err.trim() };
  } finally {
    clearTimeout(timer);
  }
}

interface Entry { path: string; prunable: boolean; locked: boolean }

/** `git worktree list --porcelain` without the main checkout (always first). */
async function linkedWorktrees(repo: string): Promise<Entry[]> {
  const r = await git(repo, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) throw new Error(`git worktree list failed: ${r.err || `exit ${r.code}`}`);
  return r.out.split("\n\n").slice(1).flatMap((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    return path ? [{ path, prunable: /^prunable/m.test(block), locked: /^locked/m.test(block) }] : [];
  });
}

async function cleanRepo(repo: string, o: Required<Omit<CleanOptions, "repos" | "lastActive">> & Pick<CleanOptions, "lastActive">, out: CleanResult): Promise<void> {
  const list = await linkedWorktrees(repo);
  const gone = list.filter((w) => w.prunable || !existsSync(w.path));
  out.pruned += gone.length;
  if (gone.length && !o.dryRun && (await git(repo, ["worktree", "prune"])).code !== 0) throw new Error("git worktree prune failed");
  for (const w of list.filter((x) => !gone.includes(x))) {
    const admin = adminDir(w.path);
    const facts: ProjectClass = classifyProject(w.path);
    const idleSince = Math.max(admin ? lastTouch(w.path, admin) : o.now, o.lastActive?.(w.path) ?? 0);
    const skip = CLAUDE_OWN.test(w.path) || w.locked || facts.kind !== "worktree" || !admin || o.now - idleSince < WORKTREE_IDLE_MS;
    // Both guards must pass: merged into the default branch, and the same safety check the sidebar's "Remove worktree" uses (clean, nothing ignored but rebuildable).
    if (skip || !(await worktreeMerged(w.path, repo)) || !(await checkRemovable(w.path)).ok) { out.kept++; continue; }
    if (o.dryRun) { out.removed.push(w.path); continue; }
    const rm = await git(repo, ["worktree", "remove", w.path]); // never --force: git refuses a dirty or locked one
    if (rm.code !== 0) { o.log(`projects clean: ${w.path} kept, git refused: ${rm.err}`); out.kept++; continue; }
    out.removed.push(w.path);
    o.log(`projects clean: removed worktree ${w.path}`);
    if (facts.branch && (await git(repo, ["branch", "-d", facts.branch])).code === 0) { out.branches.push(facts.branch); o.log(`projects clean: deleted merged branch ${facts.branch}`); }
  }
}

/** Prunes dead worktree metadata and removes clean, merged, idle worktrees of `repos`; `dryRun` reports and changes nothing. A failing repo is logged and skipped. */
export async function cleanProjectWorktrees({ repos, now = Date.now(), dryRun = false, log = console.log, lastActive }: CleanOptions): Promise<CleanResult> {
  const out: CleanResult = { dryRun, pruned: 0, removed: [], branches: [], kept: 0 };
  for (const repo of [...new Set(repos)].slice(0, MAX_REPOS)) {
    try {
      await cleanRepo(repo, { now, dryRun, log, lastActive }, out);
    } catch (err) {
      console.error(`projects clean: ${repo} skipped: ${(err as Error).message}`);
    }
  }
  return out;
}

/** "Cleaned 3 worktrees" (or "Would clean ..."), plus pruned metadata; "" when nothing happened. */
export function cleanSummary(r: CleanResult): string {
  const parts = [r.removed.length && `${r.dryRun ? "Would clean" : "Cleaned"} ${r.removed.length} worktree${r.removed.length === 1 ? "" : "s"}`, r.pruned && `${r.dryRun ? "would prune" : "pruned"} ${r.pruned} dead worktree record${r.pruned === 1 ? "" : "s"}`].filter(Boolean);
  return parts.join(", ");
}
