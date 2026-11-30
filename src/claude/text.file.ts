import { constants, lstatSync, realpathSync, statSync } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { backupPath } from "../install/install.manifest.ts";
import { HttpError } from "../server/filter.params.ts";
import { isSecretPath } from "../policy/policy.eval.paths.ts";
import { sha256 } from "../storage/json.file.ts";
import { displayPath } from "./path.display.ts";

// Bounded reads, etags, atomic writes and pruned backups for the files the Claude settings page touches (PLAN/17 §6).

/** Backups kept per suffix; older ones are deleted on the next backup. */
export const MAX_FILE_BACKUPS = 20;
/** Refusal for a write whose real target is outside the allowed roots (a symlink to somewhere else). */
export const LINK_OUTSIDE_MESSAGE = "this file is a link to somewhere else; edit it in your editor";
/** Next to each backup: one line with the display path of the file it was copied from. */
export const BACKUP_SOURCE_EXT = ".source";

const HTTP_TOO_LARGE = 413;
const BACKUP_HASH_CHARS = 8;

/** A file over its read cap; readers show it as an error row, the API answers 413 (`errorResponse` maps HttpError). */
export class FileTooLargeError extends HttpError {
  constructor(readonly path: string, readonly bytes: number, readonly maxBytes: number) {
    // Only the basename: this message reaches the browser.
    super(HTTP_TOO_LARGE, `${basename(path)} is ${bytes} bytes, over the ${maxBytes} byte limit`);
  }
}

const isMissing = (err: unknown) => ["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException)?.code ?? "");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const home = () => process.env.HOME || homedir();
const display = displayPath;

/** The file's text; undefined when it doesn't exist; FileTooLargeError past `maxBytes` (checked before reading). */
export async function readTextCapped(path: string, maxBytes: number): Promise<string | undefined> {
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  if (file.size > maxBytes) throw new FileTooLargeError(path, file.size, maxBytes);
  return file.text();
}

/** A checked file: the path as listed, the realpath it had, and the stat taken then (which a later file can share: see readPinned). */
export interface FileIdentity { path: string; real: string; ino: number; dev: number }

/** The identity of `path` now, or undefined when it can't be stat-ed (missing, loop). */
export function identityOf(path: string): FileIdentity | undefined {
  try {
    const real = realPathOf(path);
    const { ino, dev } = statSync(real);
    return { path, real, ino, dev };
  } catch (err) {
    if (err instanceof Error) return undefined; // not checkable: the caller falls back to a plain read
    throw err;
  }
}

/** O_NOFOLLOW refuses a symlink in the last part, O_NONBLOCK keeps a swapped-in pipe from hanging the open; 0 where the OS has neither. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const changed = () => new HttpError(409, "file changed while reading; try again");

/**
 * Reads the checked realpath (never the link again) through one descriptor, and refuses when that is not the file the
 * check approved. Comparing with the checked ino/dev isn't enough: a deleted file's inode number is given out again (at
 * once on Linux). So, with the file open, the listed path and the realpath must both still resolve to the checked
 * realpath, and the file there must be the open one. Those two exist at the same time, so they can't share a number.
 * `beforeOpen` is a test hook that runs between check and read, `afterOpen` one between the open and its verification.
 */
export async function readPinned(id: FileIdentity, maxBytes: number, beforeOpen?: () => void, afterOpen?: () => void): Promise<string> {
  beforeOpen?.();
  const fh = await open(id.real, OPEN_FLAGS).catch((err: unknown) => {
    const code = (err as NodeJS.ErrnoException).code ?? "";
    if (isMissing(err) || code === "ELOOP" || code === "EMLINK" || code === "EFTYPE" || code === "ENXIO") throw changed(); // gone, or a link or socket now (EFTYPE and EMLINK: BSD names)
    throw new Error(`open ${id.real}: ${msg(err)}`, { cause: err });
  });
  try {
    afterOpen?.();
    const st = await fh.stat();
    if (!st.isFile() || st.nlink > 1 || st.ino !== id.ino || st.dev !== id.dev) throw changed();
    if (resolved(id.path) !== id.real || resolved(id.real) !== id.real) throw changed();
    const there = lstatSync(id.real, { throwIfNoEntry: false });
    if (!there || there.ino !== st.ino || there.dev !== st.dev) throw changed();
    if (st.size > maxBytes) throw new FileTooLargeError(id.real, st.size, maxBytes);
    return await fh.readFile("utf8");
  } finally {
    await fh.close();
  }
}

/** The realpath of `path` now; null when it doesn't resolve. */
function resolved(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch (err) {
    if (err instanceof Error) return null; // gone or a loop: the caller refuses
    throw err;
  }
}

/** Lines in a text: a trailing newline doesn't start one more; 0 for an empty or missing text. */
export const countLines = (text: string | undefined): number => (text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0);

/** sha256 of the raw text, or "none" when the file doesn't exist (the If-Match value for a file not yet created). */
export const etagOf = (text: string | undefined): string => (text === undefined ? "none" : sha256(text));

/** Symlink-free path: the realpath, or for a missing file the realpath of its nearest existing ancestor plus the rest. */
export function realPathOf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (err) {
    if (!isMissing(err)) throw new Error(`resolve ${path}: ${msg(err)}`, { cause: err });
    const up = dirname(path);
    return up === path ? path : join(realPathOf(up), basename(path));
  }
}

/** True when both paths name the same real file (manifest paths vs a symlinked settings path). */
export const sameFile = (a: string, b: string): boolean => a === b || (!!a && !!b && realPathOf(a) === realPathOf(b));

/** True when real path `p` is `root` or inside it; `root` is resolved to its real path first. */
export function isWithin(root: string, p: string): boolean {
  const rel = relative(realPathOf(root), p);
  return !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * True when `path` is a file with more than one hard link. Its other names can be anywhere, so reads treat it as outside
 * the roots; writes are safe anyway (tmp file plus rename replaces this name only).
 */
export const isHardLinked = (path: string): boolean => {
  const s = statSync(path, { throwIfNoEntry: false });
  return s !== undefined && s.isFile() && s.nlink > 1;
};

/** User-scope files in claudeDir() that people commonly symlink into a dotfiles repo. */
const USER_DOTFILES = ["settings.json", "settings.local.json", "CLAUDE.md"];

/**
 * True for a user-scope file (literal path directly in claudeDir()) that is a symlink to a same-named, non-secret file under
 * HOME: the dotfiles-repo setup. Project-scope links never qualify. Nothing here tells a link the owner made from one an
 * agent made: that is the policy's shell floor for `.claude` paths (`namesClaudeDir` / `namesClaudeConfig` in
 * src/policy/policy.bash.claudecfg.ts, `~/.claude` paths included) plus the edit floor for files under the dir.
 */
export function isUserDotfileLink(path: string): boolean {
  if (dirname(path) !== claudeDir() || !USER_DOTFILES.includes(basename(path))) return false;
  try {
    const real = realPathOf(path);
    return basename(real) === basename(path) && !isSecretPath(real) && isWithin(home(), real);
  } catch (err) {
    if (err instanceof Error) return false; // a link loop or unreadable path is not a dotfile link
    throw err;
  }
}

/**
 * True for a user skill (literal path `claudeDir()/skills/<n>/SKILL.md`) whose real file is a SKILL.md under HOME but
 * outside claudeDir(): the `~/.claude/skills/<n>` -> `~/.agents/skills/<n>` setup. Readers may show it; it is never
 * editable (writes stay limited to `defaultWriteRoots`). Secret paths never qualify; hard links are refused by readableFile.
 */
export function isUserSkillLink(path: string): boolean {
  const skillDir = dirname(dirname(path));
  if (basename(path) !== "SKILL.md" || basename(skillDir) !== "skills" || dirname(skillDir) !== claudeDir()) return false;
  try {
    const real = realPathOf(path);
    return basename(real) === "SKILL.md" && !isSecretPath(real) && isWithin(home(), real) && !isWithin(claudeDir(), real);
  } catch (err) {
    if (err instanceof Error) return false; // a link loop or unreadable path is not a skill link
    throw err;
  }
}

/**
 * Default write roots for `path`: claudeDir(), and unless the file is in claudeDir its project root (the file's dir, or
 * the dir above when the file sits in a `.claude` dir). A user dotfile link also gets HOME (its target's root).
 */
export function defaultWriteRoots(path: string): string[] {
  if (isUserDotfileLink(path)) return [claudeDir(), home()];
  if (isWithin(claudeDir(), realPathOf(dirname(path)))) return [claudeDir()];
  const dir = dirname(path);
  return [claudeDir(), basename(dir) === ".claude" ? dirname(dir) : dir];
}

/** 409 when `path` resolves (through a symlink) outside every allowed root; returns the real path otherwise. */
export function assertWritablePath(path: string, allowedRoots: string[] = defaultWriteRoots(path)): string {
  const real = realPathOf(path);
  if (!allowedRoots.some((r) => isWithin(r, real))) throw new CliError(LINK_OUTSIDE_MESSAGE, 1, "conflict");
  return real;
}

async function modeOf(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).mode & 0o7777;
  } catch (err) {
    if (isMissing(err)) return undefined;
    throw new Error(`stat ${path}: ${msg(err)}`, { cause: err });
  }
}

/**
 * Writes through a symlink to its target: tmp file in the target's dir, the original mode copied, then rename, so Claude
 * Code (which watches the file) never reads a half-written one and a symlinked dotfile stays a symlink. 409 (nothing
 * written) when the target is outside `allowedRoots` (default `defaultWriteRoots(path)`).
 */
export async function writeTextAtomic(path: string, text: string, allowedRoots?: string[]): Promise<void> {
  const real = assertWritablePath(path, allowedRoots);
  const mode = await modeOf(real);
  const tmp = join(dirname(real), `.${basename(real)}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`);
  try {
    await mkdir(dirname(real), { recursive: true });
    await Bun.write(tmp, text);
    if (mode !== undefined) await chmod(tmp, mode);
    await rename(tmp, real);
  } catch (err) {
    await rm(tmp, { force: true });
    throw new Error(`write ${display(real)}: ${msg(err)}`, { cause: err });
  }
}

/** Backup suffix unique per real file, so pruning to MAX_FILE_BACKUPS is per file: `claude-<kind>-<scope>-<sha8>-<name>`. */
export function backupSuffixFor(kind: string, scope: string, path: string): string {
  const tag = sha256(realPathOf(path)).slice(0, BACKUP_HASH_CHARS);
  return `claude-${kind}-${scope}-${tag}-${basename(path)}`.replaceAll("/", "_");
}

/**
 * Copies the current bytes of `path` (and its mode) to `backupPath(suffix)`, writes `<backup>.source` with the source's
 * display path, and keeps the newest MAX_FILE_BACKUPS for that suffix (names start with an ISO stamp, so they sort by
 * time). Returns the backup path; undefined when `path` doesn't exist. 409 first when the write would be refused
 * (`assertWritablePath`), so an outside target is never copied.
 */
export async function backupFile(path: string, suffix: string, allowedRoots?: string[]): Promise<string | undefined> {
  assertWritablePath(path, allowedRoots);
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  const backup = backupPath(suffix);
  await Bun.write(backup, file);
  const mode = await modeOf(path);
  if (mode !== undefined) await chmod(backup, mode);
  await Bun.write(`${backup}${BACKUP_SOURCE_EXT}`, `${display(path)}\n`);
  const dir = dirname(backup);
  const old = (await readdir(dir)).filter((f) => f.endsWith(`-${suffix}`)).sort().slice(0, -MAX_FILE_BACKUPS);
  await Promise.all(old.flatMap((f) => [rm(join(dir, f), { force: true }), rm(join(dir, `${f}${BACKUP_SOURCE_EXT}`), { force: true })]));
  return backup;
}
