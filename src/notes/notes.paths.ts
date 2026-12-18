import { lstatSync, mkdirSync } from "node:fs";
import { join, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { realPath } from "../storage/path.real.ts";
import { GLOBAL_PROJECT } from "./notes.types.ts";

// Where notes live and the one place a note path is checked: appDir()/notes/<project or _global>/..., folders 0700, files 0600.
// Notes are only ever opened through `confine`, which refuses `..`, odd names and any symlink on the way.

export const NOTES_DIR_MODE = 0o700;
export const NOTES_FILE_MODE = 0o600;
export const notesRoot = (): string => join(appDir(), "notes");

/** A project key as `projectKeyOf` makes it (letters, digits, `-`), or the global folder. */
const PROJECT_RE = /^(?:_global|[A-Za-z0-9-]{1,240})$/;
/** One path segment under a project: a file name or `assets`, `.history`, `.trash`, a note id. */
const SEGMENT_RE = /^[A-Za-z0-9.][A-Za-z0-9._-]{0,200}$/;
export const NOTE_ID_RE = /^[a-z0-9]{8,32}$/;
export const SHA_RE = /^[0-9a-f]{64}$/;

const invalid = (msg: string) => new CliError(msg, 1, "invalid");

/** `project` (default the global folder) when it is a valid folder name, else a 400. */
export function projectOf(project: unknown): string {
  const p = project === undefined || project === "" ? GLOBAL_PROJECT : project;
  if (typeof p !== "string" || !PROJECT_RE.test(p)) throw invalid("project: expected a project key or _global");
  return p;
}

/** True when `p` is a symlink; a path that does not exist yet is not. */
function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error(`check ${p}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * The absolute path of `<notes>/<project>/<...parts>`. Each part is one plain segment (never `.` or `..`); no folder or file on the
 * way may be a symlink, and the real path of what exists must stay below the real notes folder. `create` makes the missing
 * folders (0700); the last part is a folder only when `dirLast` is set.
 */
export function confine(project: string, parts: readonly string[], opts: { create?: boolean; dirLast?: boolean } = {}): string {
  projectOf(project);
  for (const s of parts) if (!SEGMENT_RE.test(s) || s === "." || s === ".." || s.includes("..")) throw invalid(`unsafe note path segment ${JSON.stringify(s.slice(0, 40))}`);
  const root = notesRoot();
  if (opts.create) mkdirSync(root, { recursive: true, mode: NOTES_DIR_MODE });
  let realRoot = root;
  try {
    realRoot = realPath(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`resolve ${root}: ${(err as Error).message}`, { cause: err });
  }
  let cur = root;
  const names = [project, ...parts];
  for (const [i, name] of names.entries()) {
    cur = join(cur, name);
    if (isLink(cur)) throw invalid("a note path may not go through a symlink");
    const isDir = i < names.length - 1 || opts.dirLast;
    if (opts.create && isDir) mkdirSync(cur, { recursive: true, mode: NOTES_DIR_MODE });
  }
  let real: string;
  try {
    real = realPath(cur);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return cur; // not there yet; its folders were checked above
    throw new Error(`resolve ${cur}: ${(err as Error).message}`, { cause: err });
  }
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw invalid("a note path may not leave the notes folder");
  return cur;
}
