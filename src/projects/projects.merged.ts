import { hidden } from "../machine/process.group.ts";

// Whether a worktree's work is already in its repo (git only; kept apart from the classifier so the git chip can use it).

const GIT_TIMEOUT_MS = 10_000;
/** Names tried, in order, when the repo has no origin/HEAD: its default branch. */
const DEFAULT_BRANCHES = ["main", "master"];

async function git(cwd: string, args: string[]): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(["git", "--no-optional-locks", "-C", cwd, ...args], { stdout: "pipe", stderr: "ignore", ...hidden() });
  const timer = setTimeout(() => p.kill(), GIT_TIMEOUT_MS);
  try {
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { code, out: out.trim() };
  } finally {
    clearTimeout(timer);
  }
}

/** The repo's default branch: origin/HEAD's target, else main or master, else the main checkout's branch, else null (the caller then trusts nothing). */
export async function defaultBranch(repo: string): Promise<string | null> {
  const origin = await git(repo, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
  if (origin.code === 0 && origin.out) return origin.out;
  for (const name of DEFAULT_BRANCHES) if ((await git(repo, ["rev-parse", "--verify", "-q", `refs/heads/${name}`])).code === 0) return name;
  // Neither: the branch the main checkout has out is the one its owner treats as the default (trunk, develop, ...).
  const head = await git(repo, ["symbolic-ref", "-q", "--short", "HEAD"]);
  return head.code === 0 && head.out ? head.out : null;
}

/**
 * True when the worktree's work is safe in the repo: its branch is gone, or its HEAD is part of the default branch. False
 * when it is not, and also when git cannot tell (no default branch, git error): unknown never counts as merged.
 */
export async function worktreeMerged(worktree: string, repo: string): Promise<boolean> {
  const ref = await git(worktree, ["symbolic-ref", "-q", "HEAD"]); // exit 1 = detached HEAD
  if (ref.code === 0 && (await git(repo, ["rev-parse", "--verify", "-q", ref.out])).code !== 0) return true; // the branch no longer exists
  const head = await git(worktree, ["rev-parse", "--verify", "-q", "HEAD"]);
  const base = await defaultBranch(repo);
  if (head.code !== 0 || !base) return false;
  return (await git(repo, ["merge-base", "--is-ancestor", head.out, base])).code === 0;
}
