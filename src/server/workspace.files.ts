import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { realPath } from "../storage/path.real.ts";
import { CliError } from "../cli.error.ts";
import { sniffImage, type ImageType } from "../workspace.image.ts";
import { atomicWrite } from "./workspace.atomic.ts";
import { confine, touchesGit } from "./workspace.path.ts";

// File service of the Workspace panel (PLAN/workspace.phase2 routes 1-5). Every path goes through confine(); nothing here
// knows about HTTP beyond the status carried by FileError. Writes never follow a symlink out of the root or into .git.

export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const DEFAULT_PAGE = 200;
const MAX_PAGE = 1000;
const MAX_COUNT = 100_000; // delete confirmation: stop counting here, "100000+" is enough to warn
const STATUS = { badRequest: 400, notFound: 404, conflict: 409, tooLarge: 413, unsupported: 415 } as const;

/** An expected failure with the HTTP status and machine code the API answers with; `extra` is merged into the body. */
export class FileError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly extra?: Record<string, unknown>) {
    super(message);
  }
}

export interface TreeItem { name: string; path: string; kind: "file" | "dir" | "blocked"; size: number | null; mtime: string | null }
export type FileOp =
  | { op: "mkdir"; path: string }
  | { op: "create"; path: string; text?: string }
  | { op: "rename"; from: string; to: string }
  | { op: "delete"; path: string; confirm?: boolean };

const collator = new Intl.Collator("en", { numeric: true });
const code = (err: unknown) => (err as NodeJS.ErrnoException).code;
const posix = (rel: string) => rel.split(sep).join("/");
const sha1 = (bytes: Uint8Array) => new Bun.CryptoHasher("sha1").update(bytes).digest("hex");

/** lstat, or null when absent. */
function stat(p: string) {
  try {
    return lstatSync(p);
  } catch (err) {
    if (code(err) === "ENOENT" || code(err) === "ENOTDIR") return null;
    throw new FileError(`cannot stat ${basename(p)}: ${code(err) ?? (err as Error).message}`, 500);
  }
}

const realpathOrNull = (p: string) => {
  try {
    return realPath(p);
  } catch {
    return null; // absent or dangling: the stat that follows reports it
  }
};

/** The regular file at `rel` (symlinks to a file inside the root count); 404 when absent, 400 when it is not a file. */
export function fileAt(root: string, rel: string) {
  if (touchesGit(rel)) throw new FileError(`${rel}: .git is not readable here`, STATUS.badRequest); // its config can hold a remote token
  const target = confine(root, rel, false);
  const real = realpathOrNull(target);
  if (real && touchesGit(relative(root, real))) throw new FileError(`${rel}: .git is not readable here`, STATUS.badRequest); // a symlink into .git
  const st = stat(target) && statSync(target, { throwIfNoEntry: false });
  if (!st) throw new FileError(`${rel}: not found`, STATUS.notFound);
  if (!st.isFile()) throw new FileError(`${rel}: not a regular file`, STATUS.badRequest);
  return { target, size: st.size, mtimeMs: st.mtimeMs };
}

/** One page of a folder: folders first, then names in numeric order; `.git` left out; `cursor` is the offset of the next page. */
export function listDir(root: string, dir: string, cursor: string | null, limit: number | null): { dir: string; items: TreeItem[]; next: string | null } {
  const abs = confine(root, dir, false);
  const st = stat(abs);
  if (!st) throw new FileError(`${dir || "."}: not found`, STATUS.notFound);
  if (!st.isDirectory() && !statSync(abs).isDirectory()) throw new FileError(`${dir}: not a folder`, STATUS.badRequest);
  const offset = cursor === null || cursor === "" ? 0 : Number(cursor);
  if (!Number.isInteger(offset) || offset < 0) throw new FileError("cursor: expected the next value of a previous page", STATUS.badRequest);
  const size = limit === null ? DEFAULT_PAGE : limit;
  if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE) throw new FileError(`limit: expected 1-${MAX_PAGE}`, STATUS.badRequest);
  const all = readdirSync(abs).filter((n) => !touchesGit(n)).map((name): TreeItem => {
    const path = posix(relative(root, join(abs, name)));
    const own = lstatSync(join(abs, name));
    let kind: TreeItem["kind"] = "blocked";
    let info = own;
    try {
      if (own.isSymbolicLink()) {
        confine(root, path, false); // throws when the link leads out of the root
        info = statSync(join(abs, name));
      }
      if (info.isDirectory()) kind = "dir";
      else if (info.isFile()) kind = "file";
    } catch (err) {
      if (!(err instanceof CliError) && code(err) !== "ENOENT" && code(err) !== "ELOOP") throw err; // out of root or dangling: blocked
    }
    return { name, path, kind, size: kind === "file" ? info.size : null, mtime: kind === "blocked" ? null : info.mtime.toISOString() };
  });
  all.sort((a, b) => Number(a.kind !== "dir") - Number(b.kind !== "dir") || collator.compare(a.name, b.name));
  const items = all.slice(offset, offset + size);
  return { dir: posix(relative(root, abs)), items, next: offset + size < all.length ? String(offset + size) : null };
}

/** Text of a file with its etag (sha1 of the bytes); 413 over 2 MiB, 415 for binary. */
export function readText(root: string, rel: string): { path: string; text: string; etag: string; size: number } {
  const { target, size } = fileAt(root, rel);
  if (size > MAX_TEXT_BYTES) throw new FileError(`${rel}: over ${MAX_TEXT_BYTES} bytes, download it instead`, STATUS.tooLarge, "too-large");
  const bytes = readFileSync(target);
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) throw new FileError(`${rel}: binary file`, STATUS.unsupported, "binary");
  try {
    return { path: rel, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), etag: sha1(bytes), size };
  } catch {
    throw new FileError(`${rel}: not valid UTF-8`, STATUS.unsupported, "binary");
  }
}

/** A file to stream and, for png/jpeg/gif/webp (by magic bytes), its image type. */
export function rawFile(root: string, rel: string): { file: Blob; name: string; image: ImageType | null } {
  const { target } = fileAt(root, rel);
  const fd = openSync(target, "r");
  try {
    const head = new Uint8Array(12);
    return { file: Bun.file(target), name: basename(target), image: sniffImage(head.subarray(0, readSync(fd, head, 0, head.length, 0))) };
  } finally {
    closeSync(fd);
  }
}

function checkText(rel: string, text: unknown): string {
  if (typeof text !== "string") throw new FileError("text: expected a string", STATUS.badRequest);
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) throw new FileError(`${rel}: text is over ${MAX_TEXT_BYTES} bytes`, STATUS.tooLarge, "too-large");
  return text;
}

/** Saves `text`. `ifMatch` is the etag read earlier, or "*" to overwrite (and to create). 409 `changed-since` when the file moved on. */
export function writeText(root: string, rel: string, text: unknown, ifMatch: string): { path: string; etag: string; size: number } {
  const body = checkText(rel, text);
  const target = confine(root, rel, true);
  const st = stat(target);
  if (st && !st.isFile() && !statSync(target).isFile()) throw new FileError(`${rel}: not a regular file`, STATUS.badRequest);
  if (!st && ifMatch !== "*") throw new FileError(`${rel}: not found`, STATUS.notFound);
  if (st && ifMatch !== "*") {
    const current = sha1(readFileSync(target));
    if (current !== ifMatch) throw new FileError(`${rel}: changed since it was read`, STATUS.conflict, "changed-since", { etag: current });
  }
  const bytes = new TextEncoder().encode(body);
  try {
    atomicWrite(target, bytes);
  } catch (err) {
    throw new FileError(`${rel}: cannot write (${code(err) ?? (err as Error).message})`, code(err) === "ENOENT" ? STATUS.notFound : 500);
  }
  return { path: rel, etag: sha1(bytes), size: bytes.byteLength };
}

function countUnder(abs: string, seen = { n: 0 }): number {
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (++seen.n >= MAX_COUNT) break;
    if (e.isDirectory()) countUnder(join(abs, e.name), seen);
  }
  return seen.n;
}

/** True when a folder at or below `abs` holds a `.git` (a nested repository); stops looking at MAX_COUNT entries. */
function holdsRepo(abs: string, seen = { n: 0 }): boolean {
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (++seen.n >= MAX_COUNT) return false;
    if (touchesGit(e.name)) return true;
    if (e.isDirectory() && holdsRepo(join(abs, e.name), seen)) return true;
  }
  return false;
}

const exists = (rel: string) => new FileError(`${rel}: already exists`, STATUS.conflict, "exists");
const notRoot = (rel: string) => {
  if (!rel.replace(/[\\/.]+/g, "")) throw new FileError("path: the project folder itself cannot be changed", STATUS.badRequest);
};

/** mkdir / create / rename / delete. Never overwrites; a delete needs `confirm: true` (else 409 `confirm` with the item count). Returns the resulting path. */
export function applyOp(root: string, op: FileOp): { path: string; created: boolean } {
  try {
    switch (op.op) {
      case "mkdir": {
        notRoot(op.path);
        mkdirSync(confine(root, op.path, true));
        return { path: op.path, created: true };
      }
      case "create": {
        notRoot(op.path);
        const text = op.text === undefined ? "" : checkText(op.path, op.text);
        atomicWrite(confine(root, op.path, true), new TextEncoder().encode(text), { exclusive: true });
        return { path: op.path, created: true };
      }
      case "rename": {
        notRoot(op.from);
        notRoot(op.to);
        const from = confine(root, op.from, true);
        const to = confine(root, op.to, true);
        if (!stat(from)) throw new FileError(`${op.from}: not found`, STATUS.notFound);
        if (stat(to)) throw exists(op.to);
        if (`${to}${sep}`.startsWith(`${from}${sep}`)) throw new FileError(`${op.from}: a folder cannot move into itself`, STATUS.badRequest);
        renameSync(from, to);
        return { path: op.to, created: false };
      }
      case "delete": {
        notRoot(op.path);
        const target = confine(root, op.path, true);
        const st = stat(target);
        if (!st) throw new FileError(`${op.path}: not found`, STATUS.notFound);
        if (st.isDirectory() && holdsRepo(target)) throw new FileError(`${op.path}: This folder contains a Git repository; delete it outside Workspace`, STATUS.badRequest, "has-repo");
        if (op.confirm !== true) throw new FileError(`${op.path}: confirm the delete`, STATUS.conflict, "confirm", { count: st.isDirectory() ? countUnder(target) + 1 : 1 });
        rmSync(target, { recursive: true });
        return { path: op.path, created: false };
      }
    }
  } catch (err) {
    if (err instanceof FileError || err instanceof CliError) throw err;
    const c = code(err);
    const where = "path" in op ? op.path : op.from;
    if (c === "EEXIST") throw exists(where);
    if (c === "ENOENT" || c === "ENOTDIR") throw new FileError(`${where}: parent folder not found`, STATUS.notFound);
    throw new FileError(`${op.op} ${where}: ${c ?? (err as Error).message}`, 500);
  }
}
