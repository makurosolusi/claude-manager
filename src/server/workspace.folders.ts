import { existsSync, mkdirSync, readdirSync, realpathSync, rmdirSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { addOpenedFolder, openedFolders } from "../claude/projects.opened.ts";
import { unremoveProject } from "./workspace.sidebar.store.ts";
import { bunRunner, findGit, type GitProbe, type Runner } from "../host/shadow.git.ts";
import { FileError } from "./workspace.files.ts";
import { nameProblem } from "./workspace.name.ts";
import { inSensitiveDir, inside, rootProblem, systemRoots } from "./workspace.path.ts";

// The folder picker behind Open folder… and New project… in a plain browser: list sub-folders, open one as a project,
// create one. Only paths the owner typed or clicked are touched; nothing is created outside the picked parent.

/** Most sub-folders one listing returns. */
export const MAX_FOLDER_ENTRIES = 2000;
/** Recently opened folders shown among the quick places. */
const RECENT_PLACES = 8;
const PLACES = ["Desktop", "Documents", "Developer", "Projects", "code"];
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409 } as const;

export interface FolderEntry { name: string; path: string; hidden: boolean; git: boolean }
export interface Place { name: string; path: string }
export interface FolderListing { path: string; parent: string | null; home: string; entries: FolderEntry[]; truncated: boolean; places: Place[]; recent: Place[] }
export type GitOutcome = "initialized" | "skipped" | "missing" | "failed";
export interface Created { path: string; openedAt: string; git: GitOutcome; note?: string }

/** Temp folders inside the system roots where projects (and tests) may still live. */
const TEMP_AREAS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];

const homeDir = () => process.env.HOME || homedir();
const realOr = (p: string) => { try { return realpathSync(p); } catch { return p; } }; // a missing root still compares by its own name
const errno = (err: unknown) => (err as NodeJS.ErrnoException).code;

/** Remembers an opened folder; a project the owner removed from the Workspace comes back. */
const rememberFolder = (path: string): string => { const at = addOpenedFolder(path); unremoveProject(path); return at; };

/** `~`, `~/x` and `~\\x` to the home folder; anything else must already be absolute. */
export function expandPath(input: string): string {
  const p = input.trim();
  if (p.includes("\0")) throw new FileError("path: contains a NUL byte", HTTP.badRequest);
  const out = p === "~" ? homeDir() : /^~[\\/]/.test(p) ? join(homeDir(), p.slice(2)) : p;
  if (!isAbsolute(out)) throw new FileError(`path: "${p}" must be absolute or start with ~`, HTTP.badRequest);
  return out;
}

/** Real path of an existing folder; 404 missing, 403 unreadable, 400 a file. */
function realFolder(p: string): string {
  let real: string;
  try {
    real = realpathSync(p);
  } catch (err) {
    if (errno(err) === "ENOENT" || errno(err) === "ENOTDIR") throw new FileError(`${p}: folder not found`, HTTP.notFound, "not-found");
    if (errno(err) === "EACCES" || errno(err) === "EPERM") throw new FileError(`${p}: permission denied`, HTTP.forbidden, "denied");
    if (errno(err) === "ENAMETOOLONG") throw new FileError("path: too long", HTTP.badRequest, "bad-path");
    throw new Error(`resolve ${p}: ${(err as Error).message}`, { cause: err });
  }
  if (!statSync(real).isDirectory()) throw new FileError(`${p}: not a folder`, HTTP.badRequest, "not-a-folder");
  return real;
}

/** The real folder of a sub-folder entry (symlinks resolved), or null for files, dangling links and unreadable ones. */
function folderOf(path: string): string | null {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null; // a dangling or unreadable link is simply not offered as a folder
  }
}

/** Why the contents of a real folder are off limits (inside a system root but not a temp area, or a credential dot-dir of home), or null. */
function offLimits(real: string, home: string): string | null {
  if (systemRoots().some((r) => inside(r, real) || inside(realOr(r), real)) && !TEMP_AREAS.some((t) => inside(t, real))) return "system folders can't be opened or browsed";
  if (inSensitiveDir(home, real)) return "folders that hold credentials or settings can't be opened or browsed";
  return null;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** Sub-folders of `input` (default HOME), sorted and capped; `hidden` includes dot-folders. Files are never listed. */
export function listFolders(input: string | null, hidden: boolean): FolderListing {
  const home = realFolder(homeDir());
  const path = realFolder(input ? expandPath(input) : home);
  const blocked = offLimits(path, home);
  if (blocked) throw new FileError(`${path}: ${blocked}`, HTTP.forbidden, "blocked");
  let names: Dirent[];
  try {
    names = readdirSync(path, { withFileTypes: true });
  } catch (err) {
    if (errno(err) === "EACCES" || errno(err) === "EPERM") throw new FileError(`${path}: permission denied (on macOS, allow access in System Settings › Privacy & Security)`, HTTP.forbidden, "denied");
    throw new Error(`list ${path}: ${(err as Error).message}`, { cause: err });
  }
  const dirs = names
    .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && (hidden || !d.name.startsWith(".")))
    .sort(byName);
  const entries: FolderEntry[] = [];
  let truncated = false;
  for (const d of dirs) {
    const real = d.isSymbolicLink() ? folderOf(join(path, d.name)) : join(path, d.name);
    if (!real) continue; // dangling links and links to files are not folders, so they never count as capped
    if (entries.length === MAX_FOLDER_ENTRIES) { truncated = true; break; }
    entries.push({ name: d.name, path: real, hidden: d.name.startsWith("."), git: existsSync(join(real, ".git")) });
  }
  const places = [{ name: "Home", path: home }, ...PLACES.map((n) => ({ name: n, path: join(home, n) })).filter((p) => folderOf(p.path) !== null)];
  const recent = openedFolders().filter((f) => existsSync(f.path)).slice(0, RECENT_PLACES).map((f) => ({ name: basename(f.path), path: f.path }));
  return { path, parent: dirname(path) === path ? null : dirname(path), home, entries, truncated, places, recent }; // "/" or "C:\\"
}

/** Saves a folder the owner picked as a project; refuses what `rootProblem` refuses. */
export function openFolder(input: string): { path: string; openedAt: string } {
  const path = realFolder(expandPath(input));
  const problem = rootProblem(path);
  if (problem) throw new FileError(`${path}: ${problem}`, HTTP.badRequest, "refused");
  return { path, openedAt: rememberFolder(path) };
}

/** Injectable git for tests: the probe (`findGit`) and the runner. */
export interface GitDeps { probe?: GitProbe; run?: Runner; find?: (p?: GitProbe) => Promise<string | null> }

/** `git init` with the owner's and the system git config out of the way, as the shadow repo runs it. */
async function gitInit(dir: string, deps: GitDeps): Promise<{ git: GitOutcome; note?: string }> {
  const bin = await (deps.find ?? findGit)(deps.probe);
  if (!bin) return { git: "missing", note: "git is not installed, so the folder has no repository. On macOS run: xcode-select --install" };
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("GIT_")) env[k] = v; // no inherited repo or index
  Object.assign(env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  const r = await (deps.run ?? bunRunner)([bin, "init", "--quiet"], { env, cwd: dir });
  if (r.code === 0) return { git: "initialized" };
  console.warn(`workspace: git init in ${dir} exited ${r.code}`);
  return { git: "failed", note: `git init exited ${r.code}: ${r.err.trim().slice(0, 200)}` };
}

/** Creates `parent/name` (not recursive), optionally runs `git init`, and opens it. The parent may be HOME, else must pass `rootProblem`. */
export async function createProject(parentInput: string, name: string, git: boolean, deps: GitDeps = {}): Promise<Created> {
  const why = nameProblem(name);
  if (why) throw new FileError(`name: ${why}`, HTTP.badRequest, "bad-name");
  const home = realFolder(homeDir());
  const asked = expandPath(parentInput);
  // Refuse first so the answer does not depend on which system roots exist on this OS (/Library is macOS only).
  const early = offLimits(asked, home);
  if (early) throw new FileError(`${asked}: ${early}`, HTTP.badRequest, "refused");
  const parent = realFolder(asked);
  const problem = offLimits(parent, home) ?? (inside(join(home, "Library"), parent) ? "the Library folder is not a place for projects" : null) ?? (parent === home ? null : rootProblem(parent));
  if (problem) throw new FileError(`${parent}: ${problem}`, HTTP.badRequest, "refused");
  const path = join(parent, name);
  try {
    mkdirSync(path);
  } catch (err) {
    if (errno(err) === "EEXIST") throw new FileError(`${path} already exists`, HTTP.conflict, "exists");
    if (errno(err) === "ENAMETOOLONG") throw new FileError("name: too long for this disk", HTTP.badRequest, "bad-name");
    if (errno(err) === "EACCES" || errno(err) === "EPERM" || errno(err) === "EROFS") throw new FileError(`create ${path}: permission denied`, HTTP.forbidden, "denied");
    throw new Error(`create ${path}: ${(err as Error).message}`, { cause: err });
  }
  const refused = rootProblem(path);
  if (refused) {
    rmdirSync(path);
    throw new FileError(`${path}: ${refused}`, HTTP.badRequest, "refused");
  }
  const g = git ? await gitInit(path, deps) : { git: "skipped" as const };
  return { path, openedAt: rememberFolder(path), ...g };
}
