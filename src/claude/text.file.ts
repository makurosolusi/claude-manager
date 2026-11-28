import { chmod, mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { backupPath } from "../install/install.manifest.ts";
import { HttpError } from "../server/filter.params.ts";
import { sha256 } from "../storage/json.file.ts";

// Bounded reads, etags, atomic writes and pruned backups for the files the Claude settings page touches (PLAN/17 §6).

/** Backups kept per suffix; older ones are deleted on the next backup. */
export const MAX_FILE_BACKUPS = 20;

const HTTP_TOO_LARGE = 413;

/** A file over its read cap; readers show it as an error row, the API answers 413 (`errorResponse` maps HttpError). */
export class FileTooLargeError extends HttpError {
  constructor(readonly path: string, readonly bytes: number, readonly maxBytes: number) {
    super(HTTP_TOO_LARGE, `${path} is ${bytes} bytes, over the ${maxBytes} byte limit`);
  }
}

const isMissing = (err: unknown) => ["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException)?.code ?? "");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The file's text; undefined when it doesn't exist; FileTooLargeError past `maxBytes` (checked before reading). */
export async function readTextCapped(path: string, maxBytes: number): Promise<string | undefined> {
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  if (file.size > maxBytes) throw new FileTooLargeError(path, file.size, maxBytes);
  return file.text();
}

/** Lines in a text: a trailing newline doesn't start one more; 0 for an empty or missing text. */
export const countLines = (text: string | undefined): number => (text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0);

/** sha256 of the raw text, or "none" when the file doesn't exist (the If-Match value for a file not yet created). */
export const etagOf = (text: string | undefined): string => (text === undefined ? "none" : sha256(text));

/** The real path behind `path` (symlinks resolved); `path` itself when it doesn't exist yet. */
async function realOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if (isMissing(err)) return path;
    throw new Error(`resolve ${path}: ${msg(err)}`, { cause: err });
  }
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
 * Code (which watches the file) never reads a half-written one and a symlinked dotfile stays a symlink.
 */
export async function writeTextAtomic(path: string, text: string): Promise<void> {
  const real = await realOrSelf(path);
  const mode = await modeOf(real);
  const tmp = join(dirname(real), `.${basename(real)}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`);
  try {
    await mkdir(dirname(real), { recursive: true });
    await Bun.write(tmp, text);
    if (mode !== undefined) await chmod(tmp, mode);
    await rename(tmp, real);
  } catch (err) {
    await rm(tmp, { force: true });
    throw new Error(`write ${real}: ${msg(err)}`, { cause: err });
  }
}

/**
 * Copies the current bytes of `path` to `backupPath(suffix)` and keeps the newest MAX_FILE_BACKUPS for that suffix
 * (names start with an ISO stamp, so they sort by time). Returns the backup path; undefined when `path` doesn't exist.
 */
export async function backupFile(path: string, suffix: string): Promise<string | undefined> {
  const file = Bun.file(path);
  if (!(await file.exists())) return undefined;
  const backup = backupPath(suffix);
  await Bun.write(backup, file);
  const dir = dirname(backup);
  const old = (await readdir(dir)).filter((f) => f.endsWith(`-${suffix}`)).sort().slice(0, -MAX_FILE_BACKUPS);
  await Promise.all(old.map((f) => rm(join(dir, f), { force: true })));
  return backup;
}
