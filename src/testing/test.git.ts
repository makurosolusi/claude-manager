import { CliError } from "../cli.error.ts";

/** Hard cap on one git call; they only read the index and refs. */
const GIT_MS = 30_000;

/** Runs git in `cwd`; returns trimmed stdout, or null when git exits non-zero (the caller decides what that means). */
async function git(cwd: string, args: string[]): Promise<string | null> {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", timeout: GIT_MS, killSignal: "SIGKILL" });
  const [out, , code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (p.signalCode) throw new CliError(`git ${args[0]} timed out after ${GIT_MS / 1000}s in ${cwd}`, 1, "server");
  return code === 0 ? out.trim() : null;
}

/** The repository root that holds `cwd`. */
export async function gitRoot(cwd: string): Promise<string> {
  const root = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!root) throw new CliError(`test --changed needs a git repository: ${cwd} is not inside one`);
  return root;
}

/**
 * The commit the branch started from: the merge-base with the default branch (origin's, local main or master) that is
 * nearest HEAD, so an unpushed local main is not skipped for a stale origin. HEAD when none exists.
 */
async function baseRef(root: string): Promise<string> {
  const head = await git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  let best = { ref: "HEAD", ahead: Number.POSITIVE_INFINITY };
  for (const c of [head, "main", "master"]) {
    if (!c || (await git(root, ["rev-parse", "--verify", "--quiet", c])) === null) continue;
    const base = await git(root, ["merge-base", "HEAD", c]);
    const ahead = base ? Number(await git(root, ["rev-list", "--count", `${base}..HEAD`])) : NaN;
    if (base && ahead < best.ahead) best = { ref: base, ahead };
  }
  return best.ref;
}

/**
 * Files changed since the branch point: committed, staged and unstaged edits plus new untracked files, as paths
 * relative to `root`. Deleted files are left out (there is nothing to test).
 */
export async function changedFiles(root: string): Promise<string[]> {
  const base = await baseRef(root);
  const tracked = await git(root, ["diff", "--name-only", "--diff-filter=d", base]);
  if (tracked === null) throw new CliError(`git diff against ${base} failed in ${root}`, 1, "server");
  const fresh = (await git(root, ["ls-files", "--others", "--exclude-standard"])) ?? "";
  return [...new Set(`${tracked}\n${fresh}`.split("\n").filter(Boolean))];
}
