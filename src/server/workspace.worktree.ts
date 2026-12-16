import { realPath } from "../storage/path.real.ts";
import { gitRoot } from "../claude/claude.paths.ts";
import { CliError } from "../cli.error.ts";
import { hidden } from "../machine/process.group.ts";
import { readGit } from "./workspace.git.ts";

// Removing a linked git worktree from the Workspace sidebar. Allowed only when nothing can be lost: the worktree has no
// uncommitted or untracked files and its commits are all in the main checkout's HEAD (merged, or none of its own). The removal
// is plain `git worktree remove` without --force, so git itself refuses a locked or changed worktree too. The branch stays.

/** A git call that takes longer fails the check rather than holding the request. */
export const GIT_TIMEOUT_MS = 10_000;

/** Ignored top-level entries that a rebuild brings back; any other ignored file blocks the removal. */
const REBUILDABLE: ReadonlySet<string> = new Set(["node_modules", "dist", "build", ".next", ".turbo", "coverage", ".cache"]);
const IGNORED_LISTED = 3;

export type Removable = { ok: true; repo: string; branch: string | null } | { ok: false; reason: string };

interface Ran { code: number; out: string; err: string }

async function git(cwd: string, args: string[]): Promise<Ran> {
  const p = Bun.spawn(["git", "--no-optional-locks", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", ...hidden() });
  const timer = setTimeout(() => p.kill(), GIT_TIMEOUT_MS);
  try {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out: out.trim(), err: err.trim() };
  } finally {
    clearTimeout(timer);
  }
}

const same = (a: string, b: string): boolean => { try { return realPath(a) === realPath(b); } catch { return a === b; } }; // a missing path is never the same folder

/** Whether the worktree at `path` may be removed, with the reason in words when it may not. */
export async function checkRemovable(path: string): Promise<Removable> {
  const facts = readGit(path);
  if (!facts || facts.main || !facts.repo) return { ok: false, reason: "This is the main checkout, not a linked worktree" };
  if (!same(gitRoot(path), path)) return { ok: false, reason: "This folder is inside a worktree, not its top folder" };
  const status = await git(path, ["status", "--porcelain", "--ignored"]);
  if (status.code !== 0) return { ok: false, reason: `Could not read its status: ${status.err || `git exit ${status.code}`}` };
  const lines = status.out.split("\n").filter(Boolean);
  if (lines.some((l) => !l.startsWith("!! "))) return { ok: false, reason: "It has uncommitted or untracked files" };
  // `git worktree remove` also deletes ignored files (.env, local databases): only rebuildable folders may be there.
  const keep = lines.map((l) => l.slice(3).replace(/\/$/, "")).filter((f) => !REBUILDABLE.has(f.split("/")[0]!));
  if (keep.length) return { ok: false, reason: `It has ignored files that would be deleted: ${keep.slice(0, IGNORED_LISTED).join(", ")}${keep.length > IGNORED_LISTED ? ` and ${keep.length - IGNORED_LISTED} more` : ""}` };
  const [head, mainHead] = await Promise.all([git(path, ["rev-parse", "HEAD"]), git(facts.repo, ["rev-parse", "HEAD"])]);
  if (head.code !== 0 || mainHead.code !== 0) return { ok: false, reason: `Could not read the commits: ${head.err || mainHead.err}` };
  const merged = await git(facts.repo, ["merge-base", "--is-ancestor", head.out, mainHead.out]);
  if (merged.code === 1) return { ok: false, reason: "Its branch has commits that are not merged into the main checkout's branch" };
  if (merged.code !== 0) return { ok: false, reason: `Could not compare the commits: ${merged.err || `git exit ${merged.code}`}` };
  return { ok: true, repo: facts.repo, branch: facts.branch };
}

/** Removes the worktree (guard re-checked now) with `git worktree remove`, never --force. A refusal is a 409 CliError carrying git's own words. */
export async function removeWorktree(path: string): Promise<void> {
  const check = await checkRemovable(path);
  if (!check.ok) throw new CliError(`worktree not removed: ${check.reason}`, 1, "conflict");
  const r = await git(check.repo, ["worktree", "remove", path]);
  if (r.code !== 0) throw new CliError(`git worktree remove refused: ${r.err || `exit ${r.code}`}`, 1, "conflict");
}
