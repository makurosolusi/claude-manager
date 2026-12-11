import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { readGit } from "../server/workspace.git.ts";

// What a project folder is, for the sidebar tree and the cleanup: a repo, a linked worktree of one, a temp folder or a
// folder that is gone. Kind and parent come from paths and `.git` files only (no process).

export const PROJECT_CLASS_KINDS = ["repo", "worktree", "temp", "missing"] as const;
export type ProjectClassKind = (typeof PROJECT_CLASS_KINDS)[number];

/** Temp roots beyond os.tmpdir(); /private/var/folders is macOS's per-user temp area. */
const TEMP_ROOTS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];

export interface ProjectClass { kind: ProjectClassKind; /** Main checkout of a worktree; else null. */ parent: string | null; branch: string | null }

const real = (p: string): string => { try { return realpathSync(p); } catch { return p; } }; // gone folder: compare the name as given
const isUnder = (p: string, dir: string): boolean => p === dir || p.startsWith(`${dir}/`);

/** True when `path` lies under os.tmpdir() or a well-known temp root. HOME under a temp root is the caller's concern (tests use temp HOMEs on purpose). */
export function isTempPath(path: string, tmpDirs: readonly string[] = [tmpdir(), real(tmpdir()), ...TEMP_ROOTS]): boolean {
  const p = path.replace(/\/+$/, "");
  return tmpDirs.some((t) => isUnder(p, t.replace(/\/+$/, "")) || isUnder(real(p), t.replace(/\/+$/, "")));
}

/** Classifies a folder without spawning anything (`tmpDirs` overrides the temp roots, for tests). Missing wins, then worktree (a git fact), then temp, else repo. */
export function classifyProject(path: string, tmpDirs?: readonly string[]): ProjectClass {
  if (!existsSync(path)) return { kind: "missing", parent: null, branch: null };
  const facts = readGit(path);
  if (facts && !facts.main && facts.repo) return { kind: "worktree", parent: facts.repo, branch: facts.branch };
  return { kind: isTempPath(path, tmpDirs) ? "temp" : "repo", parent: null, branch: facts?.branch ?? null };
}

/** Home-relative display of an absolute path (`~/x`), as describeProject shows paths. */
const display = (p: string, home: string): string => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);

/**
 * Corrects a path-only classification (project.path.ts) with what is on disk: a gone folder is "missing", a git linked
 * worktree is "worktree" of its real main repo. Home and non-absolute keys (such as "(unknown)") are left as they are.
 */
export function refineProject<T extends { kind: string; repo: string | null }>(cwd: string, p: T, home: string): T {
  if (!cwd.startsWith("/") || p.kind === "home") return p;
  const c = classifyProject(cwd);
  if (c.kind === "missing") return { ...p, kind: "missing", repo: null };
  if (c.kind === "worktree" && c.parent) return { ...p, kind: "worktree", repo: display(c.parent, home) };
  return p;
}
