import { isAbsolute, join, relative, sep } from "node:path";
import { safeExists } from "./fs.safe.ts";
import type { Runner } from "./shadow.git.ts";

// Other checkouts inside a project folder (helpers' worktrees, nested repos) and the project's own git history, read only.
// Their files are somebody's work in another tree: never in a snapshot, never counted, never undone.

/** Where Claude Code keeps helpers' worktrees; excluded whether or not git lists them. */
export const WORKTREES_DIR = ".claude/worktrees";
const IN_WORKTREES = /(?:^|\/)\.claude\/worktrees(?:\/|$)/;
export const under = (dir: string, path: string): boolean => path === dir || path.startsWith(`${dir}/`);
export const inWorktree = (path: string, known: Iterable<string>): boolean => IN_WORKTREES.test(path) || [...known].some((d) => under(d, path));

/** The shadow repo's `info/exclude`: `dirs` are project-relative and taken literally. */
export const excludeText = (dirs: Iterable<string>): string =>
  ["node_modules/", ".DS_Store", `**/${WORKTREES_DIR}/`, ...[...dirs].map((d) => `/${d.replace(/[\\*?[\]!# ]/g, "\\$&")}/`)].join("\n") + "\n";

/** The first of `paths`, or of the folders on the way to them below `root`, that is the top of another git checkout; null for none. One that cannot be looked at counts. */
export async function nestedRepoOf(root: string, paths: string[]): Promise<string | null> {
  const tops = new Set(paths.flatMap((p) => p.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"))));
  for (const top of tops) {
    const has = await safeExists(join(root, top, ".git"));
    if (!has.ok || has.value) return top;
  }
  return null;
}

/** This process's environment without the git variables a hook may have left (another repo or index). */
export function envWithoutGit(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("GIT_")) env[k] = v;
  return env;
}

/** Where the project's own branch stands. */
export interface Head { sha: string; branch: string }

/** Reads the project's own git, without locks and never writing. A project that is no git repo has no worktrees and no head. */
export class ProjectGit {
  constructor(private readonly root: string, private readonly git: string, private readonly run: Runner) {}

  private async read(args: string[]): Promise<string | null> {
    const r = await this.run([this.git, "-C", this.root, ...args], { env: { ...envWithoutGit(), GIT_OPTIONAL_LOCKS: "0" }, cwd: this.root });
    return r.code === 0 ? new TextDecoder().decode(r.out) : null;
  }

  /** The worktrees of this repo that lie inside the project folder, project-relative with `/`. */
  async worktrees(): Promise<string[]> {
    const out = await this.read(["worktree", "list", "--porcelain"]);
    return (out ?? "").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => relative(this.root, l.slice("worktree ".length)))
      .filter((r) => r !== "" && r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r)).map((r) => r.split(sep).join("/"));
  }

  async head(): Promise<Head | null> {
    const [sha, branch] = (await this.read(["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"]))?.split("\n") ?? [];
    return sha && branch ? { sha, branch } : null;
  }

  /** Merges and commits the branch gained since `from`; null when that is not known (no repo, another branch, rewritten history). */
  async gained(from: Head | null): Promise<{ merges: number; commits: number } | null> {
    const to = from && await this.head();
    if (!from || !to || to.branch !== from.branch) return null;
    if (to.sha === from.sha) return { merges: 0, commits: 0 };
    if ((await this.read(["merge-base", "--is-ancestor", from.sha, to.sha])) === null) return null;
    const count = async (kind: string) => Number(await this.read(["rev-list", "--count", "--first-parent", kind, `${from.sha}..${to.sha}`]) ?? NaN);
    const [merges, commits] = await Promise.all([count("--merges"), count("--no-merges")]);
    return Number.isNaN(merges + commits) ? null : { merges, commits };
  }
}
