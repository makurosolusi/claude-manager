import { mkdirSync, rmdirSync } from "node:fs";
import { safeExists, safeReaddir, safeRealpath, safeStat, type FsEntry, type FsReason } from "../host/fs.safe.ts";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { addOpenedFolder, openedFolders } from "../claude/projects.opened.ts";
import { unremoveProject } from "./workspace.sidebar.store.ts";
import { bunRunner, findGit, type GitProbe, type Runner } from "../host/shadow.git.ts";
import { FileError } from "./workspace.files.ts";
import { nameProblem } from "./workspace.name.ts";
import { inSensitiveDir, inside, rootProblemSafe, systemRoots } from "./workspace.path.ts";

// The folder picker behind Open folder… and New project… in a plain browser: list sub-folders, open one as a project,
// create one. Only paths the owner typed or clicked are touched; nothing is created outside the picked parent. Every
// look at those paths goes through fs.safe, so a folder that never answers is a 503, not a frozen host.

/** Most sub-folders one listing returns. */
export const MAX_FOLDER_ENTRIES = 2000;
/** Recently opened folders shown among the quick places. */
const RECENT_PLACES = 8;
const PLACES = ["Desktop", "Documents", "Developer", "Projects", "code"];
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404, conflict: 409, unavailable: 503 } as const;
/** Sub-folder entries looked at in parallel; the cap stops the listing after the batch that reaches it. */
const ENTRY_BATCH = 200;
/** Longest one listing looks at its entries; those not looked at by then come back with `unavailable: true`. */
export const LISTING_DEADLINE_MS = 5_000;

/** Why a folder may not answer, for this OS: only macOS has privacy prompts, so only macOS is told about one. */
export const unavailableText = (platform: NodeJS.Platform = process.platform): string =>
  `folder did not answer (${platform === "darwin" ? "a disconnected drive, or a privacy prompt waiting in System Settings › Privacy & Security" : "a disconnected drive or an unreachable network share"}); try again in a minute`;

/** Why a folder may refuse us, for this OS: only macOS has a Privacy & Security pane to point at. */
export const deniedText = (path: string, platform: NodeJS.Platform = process.platform): string =>
  `${path}: permission denied${platform === "darwin" ? " (on macOS, allow access in System Settings › Privacy & Security)" : ""}`;

/** `unavailable`: not looked at before LISTING_DEADLINE_MS, so `path` is unresolved and `git` unknown. */
export interface FolderEntry { name: string; path: string; hidden: boolean; git: boolean; unavailable?: boolean }
export interface Place { name: string; path: string }
export interface FolderListing { path: string; parent: string | null; home: string; entries: FolderEntry[]; truncated: boolean; places: Place[]; recent: Place[] }
export type GitOutcome = "initialized" | "skipped" | "missing" | "failed";
export interface Created { path: string; openedAt: string; git: GitOutcome; note?: string }

/** Temp folders inside the system roots where projects (and tests) may still live. */
const TEMP_AREAS = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"];

const homeDir = () => process.env.HOME || homedir();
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

/** The error for a folder fs.safe could not look at: 404 missing, 403 refused, 400 too long, 503 not answering. */
function folderError(p: string, r: { reason: FsReason; code?: string }, denied = `${p}: permission denied`): FileError {
  if (r.reason === "missing") return new FileError(`${p}: folder not found`, HTTP.notFound, "not-found");
  if (r.reason === "denied") return new FileError(denied, HTTP.forbidden, "denied");
  if (r.code === "ENAMETOOLONG") return new FileError("path: too long", HTTP.badRequest, "bad-path");
  return new FileError(`${p}: ${unavailableText()}`, HTTP.unavailable, "unavailable");
}

/** Real path of an existing folder; 404 missing, 403 unreadable, 400 a file, 503 a folder that does not answer. */
async function realFolder(p: string): Promise<string> {
  const real = await safeRealpath(p);
  if (!real.ok) throw folderError(p, real);
  const st = await safeStat(real.value);
  if (!st.ok) throw folderError(p, st);
  if (st.value.kind !== "dir") throw new FileError(`${p}: not a folder`, HTTP.badRequest, "not-a-folder");
  return real.value;
}

/** The real folder of a sub-folder entry (symlinks resolved), or null for files, dangling links and unreadable ones. */
async function folderOf(path: string): Promise<string | null> {
  const real = await safeRealpath(path);
  if (!real.ok) return null; // a dangling, unreadable or unanswering link is simply not offered as a folder
  const st = await safeStat(real.value);
  return st.ok && st.value.kind === "dir" ? real.value : null;
}

const hasGit = async (dir: string): Promise<boolean> => { const r = await safeExists(join(dir, ".git")); return r.ok && r.value; };

/** Why the contents of a real folder are off limits (inside a system root but not a temp area, or a credential dot-dir of home), or null. */
async function offLimits(real: string, home: string): Promise<string | null> {
  const roots = systemRoots();
  const reals = await Promise.all(roots.map(async (r) => { const x = await safeRealpath(r); return x.ok ? x.value : r; })); // a missing root still compares by its own name
  if (roots.some((r, i) => inside(r, real) || inside(reals[i]!, real)) && !TEMP_AREAS.some((t) => inside(t, real))) return "system folders can't be opened or browsed";
  if (inSensitiveDir(home, real)) return "folders that hold credentials or settings can't be opened or browsed";
  return null;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** A listed sub-folder, or null when a link does not lead to a folder. */
async function entryOf(path: string, d: FsEntry): Promise<FolderEntry | null> {
  const real = d.kind === "link" ? await folderOf(join(path, d.name)) : join(path, d.name);
  return real ? { name: d.name, path: real, hidden: d.name.startsWith("."), git: await hasGit(real) } : null;
}

/** `p`'s value, or `late` when it takes longer than `ms` (it keeps running; its answer is dropped). */
async function within<T>(p: Promise<T>, ms: number, late: T): Promise<T> {
  if (ms <= 0) return late;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((done) => { timer = setTimeout(() => done(late), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Sub-folders of `input` (default HOME), sorted and capped; `hidden` includes dot-folders. Files are never listed. */
export async function listFolders(input: string | null, hidden: boolean): Promise<FolderListing> {
  const deadline = Date.now() + LISTING_DEADLINE_MS;
  const home = await realFolder(homeDir());
  const path = await realFolder(input ? expandPath(input) : home);
  const blocked = await offLimits(path, home);
  if (blocked) throw new FileError(`${path}: ${blocked}`, HTTP.forbidden, "blocked");
  const names = await safeReaddir(path);
  if (!names.ok) throw folderError(path, names, deniedText(path));
  const dirs = names.value
    .filter((d) => (d.kind === "dir" || d.kind === "link") && (hidden || !d.name.startsWith(".")))
    .sort(byName);
  const entries: FolderEntry[] = [];
  let truncated = false;
  for (let i = 0; i < dirs.length && !truncated; i += ENTRY_BATCH) {
    const batch = dirs.slice(i, i + ENTRY_BATCH);
    const late = (d: FsEntry): FolderEntry => ({ name: d.name, path: join(path, d.name), hidden: d.name.startsWith("."), git: false, unavailable: true });
    for (const e of await Promise.all(batch.map((d) => within(entryOf(path, d), deadline - Date.now(), late(d))))) {
      if (!e) continue; // dangling links and links to files are not folders, so they never count as capped
      if (entries.length === MAX_FOLDER_ENTRIES) { truncated = true; break; }
      entries.push(e);
    }
  }
  const quick = await Promise.all(PLACES.map(async (n) => ({ name: n, path: join(home, n), ok: (await folderOf(join(home, n))) !== null })));
  const places = [{ name: "Home", path: home }, ...quick.filter((p) => p.ok).map(({ name, path: at }) => ({ name, path: at }))];
  const opened = await Promise.all(openedFolders().map(async (f) => { const r = await safeExists(f.path); return r.ok && r.value ? f.path : null; }));
  const recent = opened.filter((p): p is string => p !== null).slice(0, RECENT_PLACES).map((p) => ({ name: basename(p), path: p }));
  return { path, parent: dirname(path) === path ? null : dirname(path), home, entries, truncated, places, recent }; // "/" or "C:\\"
}

/** Saves a folder the owner picked as a project; refuses what `rootProblem` refuses. */
export async function openFolder(input: string): Promise<{ path: string; openedAt: string }> {
  const path = await realFolder(expandPath(input));
  const problem = await rootProblemSafe(path);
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
  const home = await realFolder(homeDir());
  const asked = expandPath(parentInput);
  // Refuse first so the answer does not depend on which system roots exist on this OS (/Library is macOS only).
  const early = await offLimits(asked, home);
  if (early) throw new FileError(`${asked}: ${early}`, HTTP.badRequest, "refused");
  const parent = await realFolder(asked);
  const problem = (await offLimits(parent, home)) ?? (inside(join(home, "Library"), parent) ? "the Library folder is not a place for projects" : null) ?? (parent === home ? null : await rootProblemSafe(parent));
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
  const refused = await rootProblemSafe(path);
  if (refused) {
    rmdirSync(path);
    throw new FileError(`${path}: ${refused}`, HTTP.badRequest, "refused");
  }
  const g = git ? await gitInit(path, deps) : { git: "skipped" as const };
  return { path, openedAt: rememberFolder(path), ...g };
}
