import { lstatSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { realPath } from "../storage/path.real.ts";
import nodePath, { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import { safeRealpath, safeStat } from "../host/fs.safe.ts";

// Path confinement for the workspace file APIs (PLAN/workspace decision 7): every path is a relative path under the real
// path of a known project folder. Pure functions over the filesystem; the caller supplies the known project folders.

const GIT_DIR = ".git";
const POSIX_ROOTS = ["/etc", "/usr", "/bin", "/sbin", "/var", "/private", "/System", "/Library", "/opt", "/tmp"];
/** First segment under HOME that holds credentials or tool config: never a project, nor anything inside (any case). */
export const SENSITIVE_HOME_DIRS = [".ssh", ".aws", ".gnupg", ".config", ".claude", ".claude-manager", ".kube", ".docker", "AppData"];
/** Windows device names, reserved in every folder and with any extension (`nul.txt` is NUL). */
const DEVICE_RE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\s*\..*)?$/i;
type PathApi = typeof nodePath;
const pathOf = (platform: string): PathApi => (platform === "win32" ? nodePath.win32 : nodePath.posix);

/**
 * System folders that cannot be a project themselves (their subfolders can: /tmp/x, /var/folders/...). On Windows, from
 * the environment: %SystemRoot%, %ProgramFiles%, %ProgramFiles(x86)%, %ProgramData%. Drive roots are refused separately.
 */
export function systemRoots(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  if (platform !== "win32") return POSIX_ROOTS;
  const drive = env.SystemDrive || "C:";
  return [env.SystemRoot || `${drive}\\Windows`, env.ProgramFiles || `${drive}\\Program Files`, env["ProgramFiles(x86)"] || `${drive}\\Program Files (x86)`, env.ProgramData || `${drive}\\ProgramData`];
}

const bad = (message: string) => new CliError(message, 1, "invalid");
const homeDir = () => process.env.HOME || homedir();
const realOrNull = (p: string): string | null => {
  try {
    return realPath(p);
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
/** True when `p` is `root` or below it (`P` = the platform's path module; win32 compares without case). */
export const inside = (root: string, p: string, P: PathApi = nodePath) => {
  const rel = P.relative(root, p);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${P.sep}`) && !P.isAbsolute(rel)); // "..foo" is a name, not a parent
};

/**
 * True when `real` is a credential dir of `home` or inside one. The temp folder is exempt when it lives in one (Windows:
 * %LOCALAPPDATA%\Temp), so its subfolders can still be projects.
 */
export function inSensitiveDir(home: string, real: string, P: PathApi = nodePath, tmp = tmpdir()): boolean {
  if (!inside(home, real, P) || P.relative(home, real) === "") return false;
  if (inside(home, tmp, P) && inside(tmp, real, P) && P.relative(tmp, real) !== "") return false;
  const first = P.relative(home, real).split(/[\\/]/)[0]!.toLowerCase();
  return SENSITIVE_HOME_DIRS.some((d) => d.toLowerCase() === first);
}

/** Why the real folder `real` can't be a project by its name alone (a drive or "/" root, home or a parent of it, a system root, a credential dir), or null. */
export function namedRootProblem(real: string, home: string | null, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env, tmp = tmpdir()): string | null {
  const P = pathOf(platform);
  const same = (a: string, b: string) => P.relative(a, b) === "";
  if (P.parse(real).root === real || (home !== null && inside(real, home, P))) return "the home folder, its parents and / are not projects";
  if (systemRoots(platform, env).some((r) => same(r, real) || same(realOrNull(r) ?? r, real))) return "system folders are not projects";
  if (home !== null && inSensitiveDir(home, real, P, tmp)) return "folders that hold credentials or settings are not projects";
  return null;
}

/** Why `path` cannot be a project folder (missing, not a folder, or what `namedRootProblem` refuses), or null when it can. */
export function rootProblem(path: string): string | null {
  const real = realOrNull(path);
  if (real === null) return "the project folder no longer exists";
  if (!statSync(real).isDirectory()) return "the project is not a folder";
  return namedRootProblem(real, realOrNull(homeDir()));
}

/** `rootProblem` for a path the owner just picked, looked at through fs.safe: a folder that does not answer is refused, never waited on. */
export async function rootProblemSafe(path: string): Promise<string | null> {
  const real = await safeRealpath(path);
  if (!real.ok) return real.reason === "missing" ? "the project folder no longer exists" : `the project folder can't be read (${real.reason})`;
  const st = await safeStat(real.value);
  if (!st.ok) return `the project folder can't be read (${st.reason})`;
  if (st.value.kind !== "dir") return "the project is not a folder";
  const home = await safeRealpath(homeDir());
  return namedRootProblem(real.value, home.ok ? home.value : null);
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
 * Why Windows would read `rel` as something other than the plain relative path it looks like, or null: UNC and `\\?\`
 * paths, `:` (alternate data streams `a.txt:x`, drive-relative `C:foo`), a trailing dot or space (`.git.` is `.git`),
 * device names (`NUL`, `com1.txt`); for a write also 8.3 short names (`GIT~1` is `.git`).
 */
export function windowsNameProblem(rel: string, write: boolean): string | null {
  if (/^[\\/]{2}/.test(rel)) return "UNC and \\\\?\\ paths are not allowed";
  for (const s of rel.split(/[\\/]+/)) {
    if (s.includes(":")) return `"${s}": ":" is not allowed (alternate data streams, drive-relative paths)`;
    if (s !== "." && s !== ".." && /[. ]$/.test(s)) return `"${s}": a name can't end with a dot or a space`;
    if (DEVICE_RE.test(s)) return `"${s}" is a reserved device name`;
    if (write && /~\d/.test(s)) return `"${s}" looks like a short (8.3) name`;
  }
  return null;
}

/**
 * Absolute path of `rel` inside `root` (a real path from resolveRoot). Refuses NUL, absolute paths, `..`, Windows names
 * that mean something else (`windowsNameProblem`, on win32), and a final path whose real location (or that of its nearest
 * existing parent) is outside the root, so a symlink cannot lead out. `write` also refuses anything inside `.git`.
 */
export function confine(root: string, rel: string, write: boolean, platform: string = process.platform): string {
  if (rel.includes("\0")) throw bad("path: contains a NUL byte");
  const winProblem = platform === "win32" ? windowsNameProblem(rel, write) : null;
  if (winProblem) throw bad(`path: ${winProblem}`);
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
