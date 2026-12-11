// Pure path classification shared by the server (enriches /api/projects) and the web bundle (kind list). No node imports.

/** What a project cwd is: a real project, a git worktree, a temp dir, a folder that no longer exists, the home dir itself, or something outside home. */
export const PROJECT_KINDS = ["project", "worktree", "temp", "missing", "home", "other"] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

/** Machine facts the classification needs; the browser cannot know them. */
export interface PathEnv { home: string; tmpDirs: string[] }

export interface ProjectPath {
  /** Full cwd with the home dir shown as `~`. */
  path_display: string;
  /** Basename of the cwd. */
  name: string;
  /** Display path of the parent directory. */
  parent: string;
  kind: ProjectKind;
  /** Display path of the repo a worktree belongs to (`<repo>/.claude/worktrees/x`, `<repo>/.git/worktrees/x`); else null. */
  repo: string | null;
  /** Set on a parent made up for worktrees whose main repo has no usage rows ("not opened"); never sent by the server. */
  synthetic?: true;
}

const WORKTREE_REPO = /^(.+?)[\\/]\.(?:claude|git)[\\/]worktrees(?:[\\/]|$)/;
/** A Windows path (`C:\x`, `\\server\share`): either slash separates, case is ignored. */
const isWin = (p: string) => /^[A-Za-z]:(?:[\\/]|$)|^\\\\/.test(p);
const DRIVE_ROOT = /^[A-Za-z]:[\\/]*$/;
const isRoot = (p: string) => p === "/" || DRIVE_ROOT.test(p);
const trimSlash = (p: string) => (DRIVE_ROOT.test(p) ? `${p.slice(0, 2)}\\` : p.length > 1 ? p.replace(/[\\/]+$/, "") || "/" : p);
const key = (p: string) => (isWin(p) ? p.replaceAll("/", "\\").toLowerCase() : p);
const under = (p: string, dir: string) =>
  dir !== "" && !isRoot(dir) && (key(p) === key(dir) || key(p).startsWith(`${key(dir)}${isWin(dir) ? "\\" : "/"}`));
const lastSep = (p: string) => Math.max(p.lastIndexOf("/"), isWin(p) ? p.lastIndexOf("\\") : -1);
const dirname = (p: string) => {
  const i = lastSep(p);
  return isWin(p) && /^[A-Za-z]:$/.test(p.slice(0, i)) ? p.slice(0, i + 1) : i > 0 ? p.slice(0, i) : "/";
};

/** Classifies a cwd. Home wins over temp, so a HOME that lives under /var/folders still holds real projects. */
export function describeProject(cwd: string, env: PathEnv): ProjectPath {
  const p = trimSlash(cwd);
  const home = trimSlash(env.home);
  const show = (x: string) => (under(x, home) ? `~${x.slice(home.length)}` : x);
  const hasWorktrees = p.split(isWin(p) ? /[\\/]/ : "/").includes("worktrees");
  const kind: ProjectKind =
    key(p) === key(home) || isRoot(p) ? "home"
    : under(p, home) ? (hasWorktrees ? "worktree" : "project")
    : env.tmpDirs.some((t) => under(p, trimSlash(t))) ? "temp"
    : hasWorktrees ? "worktree"
    : "other";
  const repo = kind === "worktree" ? WORKTREE_REPO.exec(p)?.[1] : undefined;
  return { path_display: show(p), name: p.slice(lastSep(p) + 1) || p, parent: show(dirname(p)), kind, repo: repo ? show(repo) : null };
}
