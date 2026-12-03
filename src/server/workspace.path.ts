import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CliError } from "../cli.error.ts";

// Path confinement for the workspace file APIs (PLAN/workspace decision 7): every path is a relative path under the real
// path of a known project folder. Pure functions over the filesystem; the caller supplies the known project folders.

const GIT_DIR = ".git";
/** System folders that cannot be a project themselves (their subfolders can: /tmp/x, /var/folders/...). */
export const SYSTEM_ROOTS = ["/etc", "/usr", "/bin", "/sbin", "/var", "/private", "/System", "/Library", "/opt", "/tmp"];
/** First segment under HOME that holds credentials or tool config: never a project, nor anything inside. */
export const SENSITIVE_HOME_DIRS = [".ssh", ".aws", ".gnupg", ".config", ".claude", ".claude-manager", ".kube", ".docker"];

const bad = (message: string) => new CliError(message, 1, "invalid");
const homeDir = () => process.env.HOME || homedir();
const realOrNull = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return null;
    throw new CliError(`cannot resolve ${p}: ${(err as Error).message}`);
  }
};
/** lstat-based, so a dangling symlink counts as present (its real path then fails below instead of being written through). */
const present = (p: string): boolean => {
  try {
    lstatSync(p);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw new CliError(`cannot stat ${p}: ${(err as Error).message}`);
  }
};
/** True when `p` is `root` or below it. */
export const inside = (root: string, p: string) => {
  const rel = relative(root, p);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); // "..foo" is a name, not a parent
};

/** Why `path` cannot be a project folder (missing, not a folder, "/", the home folder or a parent of it, a system root, a sensitive dot-dir of home), or null when it can. */
export function rootProblem(path: string): string | null {
  const real = realOrNull(path);
  if (real === null) return "the project folder no longer exists";
  if (!statSync(real).isDirectory()) return "the project is not a folder";
  const home = realOrNull(homeDir());
  if (real === sep || (home !== null && inside(real, home))) return "the home folder, its parents and / are not projects";
  if (SYSTEM_ROOTS.some((r) => real === r || real === realOrNull(r))) return "system folders are not projects";
  if (home !== null && inside(home, real) && SENSITIVE_HOME_DIRS.includes(relative(home, real).split(sep)[0]!)) return "folders that hold credentials or settings are not projects";
  return null;
}

/** The real path of `cwd` when it is one of `known` project folders; refuses home, "/", files and anything unknown. */
export function resolveRoot(cwd: string, known: readonly string[]): string {
  if (!known.includes(cwd)) throw bad("root: not a known project folder");
  const problem = rootProblem(cwd);
  if (problem) throw bad(`root: ${problem}`);
  return realOrNull(cwd)!;
}

/** True when any segment is `.git` (case-insensitive: macOS volumes usually are). */
export const touchesGit = (rel: string) => rel.split(/[\\/]+/).some((s) => s.toLowerCase() === GIT_DIR);

/**
 * Absolute path of `rel` inside `root` (a real path from resolveRoot). Refuses NUL, absolute paths, `..`, and a final path
 * whose real location (or that of its nearest existing parent) is outside the root, so a symlink cannot lead out.
 * `write` also refuses anything inside `.git`.
 */
export function confine(root: string, rel: string, write: boolean): string {
  if (rel.includes("\0")) throw bad("path: contains a NUL byte");
  if (isAbsolute(rel) || rel.startsWith("~")) throw bad("path: must be relative to the project folder");
  if (rel.split(/[\\/]+/).includes("..")) throw bad("path: \"..\" is not allowed");
  if (write && touchesGit(rel)) throw bad("path: writing into .git is not allowed");
  const target = resolve(join(root, rel));
  if (!inside(root, target)) throw bad("path: outside the project folder");
  let probe = target;
  while (!present(probe) && probe !== root) probe = dirname(probe);
  const real = realOrNull(probe);
  if (real === null || !inside(root, real)) throw bad("path: leads outside the project folder");
  // The lexical .git ban above does not see a symlink (docs/h -> ../.git/hooks): check where the write would really land.
  if (write && touchesGit(relative(root, join(real, relative(probe, target))))) throw bad("path: writing into .git is not allowed");
  return target;
}
