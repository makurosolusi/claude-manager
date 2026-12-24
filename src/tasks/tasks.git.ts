import { hidden } from "../machine/process.group.ts";
import { defaultBranch } from "../projects/projects.merged.ts";

// Git facts the task guard needs (plan §3, §7, §18.2): is a commit merged, are a run's files clean and in the base, which
// branch a worktree is on. Every call has a short timeout so the host stays responsive; a failure counts as "no".

/** Longest one git call may run. */
export const TASKS_GIT_TIMEOUT_MS = 2000;
/** How long a repo's default branch is trusted before it is looked up again. */
const BASE_TTL_MS = 10 * 60_000;

export interface GitOut {
  code: number;
  out: string;
  timedOut: boolean;
}

/** Runs `git -C cwd …` with a timeout; a timed-out call is killed and reports `timedOut`. A spawn failure throws. */
export async function gitQuick(cwd: string, args: string[], timeoutMs = TASKS_GIT_TIMEOUT_MS): Promise<GitOut> {
  const p = Bun.spawn(["git", "--no-optional-locks", "-C", cwd, ...args], { stdout: "pipe", stderr: "ignore", ...hidden() });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; p.kill(); }, timeoutMs);
  try {
    const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { code, out: out.trim(), timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** The git checks of the task ticker, with their caches. */
export interface GitCheck {
  /** True when `sha` is in the repo's default branch (local or origin), by ancestry or by `git cherry` (a rebase). Cached when true. */
  merged(root: string, sha: string): Promise<boolean>;
  /**
   * True when the work of `branch` is in the default branch. A branch that still exists: its tip is merged. A branch that is gone:
   * its head commit `head` (the last commit a run reported) is merged, or a merge commit in the base names the branch.
   */
  branchMerged(root: string, branch: string, head: string | null): Promise<boolean>;
  /**
   * True when `files` are clean in `root` and base commits made after the run ended (`endedMs`) changed at least half of them
   * (a squash merge, §18.2). Another commit that touches only some of the files does not count.
   */
  cleanInBase(root: string, files: readonly string[], endedMs: number): Promise<boolean>;
  /** Like `cleanInBase`, but every one of `files` must have changed in the base since `sinceMs`. */
  allInBase(root: string, files: readonly string[], sinceMs: number): Promise<boolean>;
  /** True when the commit `sha` was made after `sinceMs` and touches at least one of `files`. */
  ownCommit(root: string, sha: string, sinceMs: number, files: readonly string[]): Promise<boolean>;
  /** True when a local branch holds a commit since `sinceMs` on one of `files` that the default branch lacks, or git cannot say. */
  unmerged(root: string, files: readonly string[], sinceMs: number): Promise<boolean>;
  /** Where the default branch stands now; null when git cannot say. */
  tip(root: string): Promise<string | null>;
  /** `files` without the gitignored ones; all of them when git cannot say. */
  unignored(root: string, files: readonly string[]): Promise<string[]>;
  /** The branch `cwd` has out, or null (detached, not a repo, timeout). */
  branch(cwd: string): Promise<string | null>;
}

/** The ticker's git checks; each failure or timeout logs one line and answers "no". */
export function gitCheck(log: (line: string) => void, timeoutMs = TASKS_GIT_TIMEOUT_MS): GitCheck {
  const mergedCache = new Set<string>();
  const bases = new Map<string, { base: string | null; at: number }>();
  const run = async (cwd: string, args: string[]): Promise<GitOut | null> => {
    try {
      const r = await gitQuick(cwd, args, timeoutMs);
      if (r.timedOut) log(`tasks: git ${args[0]} in ${cwd} timed out after ${timeoutMs} ms`);
      return r.timedOut ? null : r;
    } catch (err) {
      log(`tasks: git ${args[0]} in ${cwd} failed: ${(err as Error).message}`);
      return null;
    }
  };
  const baseOf = async (root: string): Promise<string | null> => {
    const hit = bases.get(root);
    if (hit && Date.now() - hit.at < BASE_TTL_MS) return hit.base;
    let base: string | null;
    try {
      base = await defaultBranch(root);
    } catch (err) {
      log(`tasks: default branch of ${root} unknown: ${(err as Error).message}`);
      base = null;
    }
    bases.set(root, { base, at: Date.now() });
    return base;
  };
  // Merges are local before any push: try the base without `origin/` too.
  const candidates = (base: string) => new Set([base.replace(/^origin\//, ""), base]);
  const merged = async (root: string, sha: string): Promise<boolean> => {
    const key = `${root}\0${sha}`;
    if (mergedCache.has(key)) return true;
    const base = await baseOf(root);
    if (!base) return false;
    for (const cand of candidates(base)) {
      const anc = await run(root, ["merge-base", "--is-ancestor", sha, cand]);
      if (!anc) return false;
      const cherry = anc.code === 0 ? null : await run(root, ["cherry", cand, sha]);
      const lines = cherry?.code === 0 ? cherry.out.split("\n").filter(Boolean) : [];
      if (anc.code === 0 || (lines.length > 0 && lines.every((l) => l.startsWith("-")))) {
        mergedCache.add(key);
        return true;
      }
    }
    return false;
  };
  // git prints repo-relative paths; a run's files may be absolute (an Edit's file_path).
  const among = (files: readonly string[], printed: readonly string[]) => files.filter((f) => printed.some((t) => f === t || f.endsWith(`/${t}`)));
  const NAMES = ["-c", "core.quotePath=false"];
  /** How many of `files` base commits changed since `sinceMs`; null when one is not clean or git cannot say. */
  const changedInBase = async (root: string, files: readonly string[], sinceMs: number): Promise<number | null> => {
    if (!files.length) return null;
    const st = await run(root, ["status", "--porcelain", "--", ...files]);
    if (!st || st.code !== 0 || st.out) return null;
    const base = await baseOf(root);
    if (!base) return null;
    // Local merges too: origin lags until somebody pushes. The one of the two that does not exist is skipped.
    const lg = await run(root, [...NAMES, "log", "--ignore-missing", "--name-only", "--format=", `--since=${new Date(sinceMs).toISOString()}`, ...candidates(base), "--", ...files]);
    return lg && lg.code === 0 ? among(files, lg.out.split("\n").filter(Boolean)).length : null;
  };
  return {
    merged,
    async allInBase(root, files, sinceMs) {
      return (await changedInBase(root, files, sinceMs)) === files.length;
    },
    async ownCommit(root, sha, sinceMs, files) {
      const r = await run(root, [...NAMES, "show", "--name-only", "--format=%ct", "-m", "--first-parent", sha, "--"]);
      if (!r || r.code !== 0) return false;
      const [at, ...printed] = r.out.split("\n").filter(Boolean);
      return Number(at) >= Math.floor(sinceMs / 1000) && among(files, printed).length > 0;
    },
    async unmerged(root, files, sinceMs) {
      const base = await baseOf(root);
      if (!base) return true;
      const r = await run(root, ["log", "--ignore-missing", "-n1", "--format=%H", `--since=${new Date(sinceMs).toISOString()}`, "--branches", "--not", ...candidates(base), "--", ...files]);
      return !r || r.code !== 0 || r.out !== "";
    },
    async tip(root) {
      const base = await baseOf(root);
      if (!base) return null;
      // A candidate that does not exist (no origin) makes the exit code non-zero; the others are still printed.
      const r = await run(root, ["rev-parse", ...candidates(base)]);
      return r?.out || null;
    },
    async unignored(root, files) {
      const r = await run(root, [...NAMES, "check-ignore", "--", ...files]);
      const ignored = new Set(r?.code === 0 ? r.out.split("\n") : []);
      return files.filter((f) => !ignored.has(f));
    },
    async branchMerged(root, branch, head) {
      const ref = await run(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
      if (!ref) return false;
      // A branch that still exists is merged only when its own tip is in the base; a merge commit naming it proves nothing about later commits.
      if (ref.code === 0) return ref.out ? merged(root, ref.out) : false;
      if (head && (await merged(root, head))) return true;
      const base = await baseOf(root);
      if (!base) return false;
      for (const cand of candidates(base)) {
        const hit = await run(root, ["log", "--merges", "-n1", "--format=%H", "-F", `--grep='${branch}'`, `--grep=/${branch}`, cand]);
        if (hit?.code === 0 && hit.out) return true;
      }
      return false;
    },
    async cleanInBase(root, files, endedMs) {
      const hit = await changedInBase(root, files, endedMs);
      return hit !== null && hit * 2 >= files.length;
    },
    async branch(cwd) {
      const r = await run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
      return r && r.code === 0 && r.out && r.out !== "HEAD" ? r.out : null;
    },
  };
}
