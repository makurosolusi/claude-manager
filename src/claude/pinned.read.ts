import { constants, lstatSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { HttpError } from "../server/filter.params.ts";
import { FileTooLargeError } from "./text.file.ts";

// Reads that check and read the same file: open first, then judge the open descriptor's own real path. A path that is
// looked up again can name another file by then (a link moved out, in and out again), an open descriptor can't.

const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;
const HTTP_UNAVAILABLE = 503;

/** The file moved, was replaced or was rewritten around the read. An editor's atomic save looks like this too. */
export class FileChangedError extends HttpError {
  constructor() {
    super(HTTP_CONFLICT, "file changed while reading; try again");
  }
}

/** The file exists but the OS won't let this user read it. */
export class FileUnreadableError extends HttpError {
  constructor(path: string) {
    super(HTTP_FORBIDDEN, `${basename(path)} can't be read (permission denied); check its file permissions`);
  }
}

/** The system can't say which file the descriptor is, so it can't be checked and is not read. */
export class FileUncheckedError extends HttpError {
  constructor(path: string, cause: unknown) {
    super(HTTP_UNAVAILABLE, `${basename(path)} was not read: this system can't confirm which file it is (${cause instanceof Error ? cause.message : String(cause)}); open it in your editor`);
    this.cause = cause;
  }
}

/** What the open descriptor says about itself. */
export interface Pin { real: string; nlink: number }
/** True when the open file may be read; a refusal is a FileChangedError, since callers check the path before they open it. */
export type Judge = (pin: Pin) => boolean;
/** Test hooks: before the open, between the open and its checks, after the file is read and closed, and the kernel's answer. */
export interface PinHooks { beforeOpen?: () => void; afterOpen?: () => void; afterRead?: () => void; fdPath?: (fd: number) => Promise<string> }

/** O_NONBLOCK keeps a swapped-in pipe from hanging the open; 0 where the OS doesn't have it. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0);
/** Open failures of a path that is a loop, a socket or a pipe now (EFTYPE and EMLINK: BSD names). */
const SWAPPED_CODES = ["ELOOP", "EMLINK", "EFTYPE", "ENXIO", "EOPNOTSUPP"];

// macOS <sys/proc_info.h>: struct vnode_fdinfowithpath = proc_fileinfo (24) + vnode_info (152) + path (MAXPATHLEN).
// proc_pidfdinfo rather than fcntl(F_GETPATH): fcntl is variadic, which bun:ffi can't call on arm64.
const PROC_PIDFDVNODEPATHINFO = 2;
const VNODE_PATH_OFFSET = 176;
const VNODE_FDINFO_BYTES = 1200;
const LIBPROC = "/usr/lib/libproc.dylib";

/** Fills `buf` with the descriptor's vnode info and returns the byte count the kernel wrote. */
export type FdInfo = (fd: number, buf: Buffer) => number;

/** Loads libproc; throws when the library or the symbol isn't there. */
export async function loadFdInfo(lib = LIBPROC, symbol = "proc_pidfdinfo"): Promise<FdInfo> {
  const { dlopen, ptr } = await import("bun:ffi");
  const call = dlopen(lib, { [symbol]: { args: ["i32", "i32", "i32", "ptr", "i32"], returns: "i32" } }).symbols[symbol];
  if (typeof call !== "function") throw new Error(`${lib} has no ${symbol}`);
  return (fd, buf) => call(process.pid, fd, PROC_PIDFDVNODEPATHINFO, ptr(buf), buf.length);
}

/**
 * Asks the kernel for the real path of an open descriptor; throws when it can't tell, so the caller refuses the read. The
 * library is loaded by the first macOS read and once only: a failed load stays failed until the process restarts.
 */
export function fdPathReader(platform: string = process.platform, load: () => Promise<FdInfo> = loadFdInfo): (fd: number) => Promise<string> {
  let info: Promise<FdInfo> | undefined;
  return async (fd) => {
    if (platform === "linux") return readlinkSync(`/proc/self/fd/${fd}`);
    if (platform !== "darwin") throw new Error(`no descriptor path on ${platform}`);
    const buf = Buffer.alloc(VNODE_FDINFO_BYTES);
    const n = (await (info ??= load()))(fd, buf);
    if (n !== VNODE_FDINFO_BYTES) throw new Error(`proc_pidfdinfo answered ${n} of ${VNODE_FDINFO_BYTES} bytes`);
    const end = buf.indexOf(0, VNODE_PATH_OFFSET);
    const path = end < 0 ? "" : buf.toString("utf8", VNODE_PATH_OFFSET, end);
    if (!path.startsWith("/")) throw new Error("proc_pidfdinfo gave no path");
    return path;
  };
}
const kernelPath = fdPathReader();

/** The path to judge. A failing kernel call refuses the read; it never falls back to looking the path up. */
async function descriptorPath(fh: FileHandle, path: string, hooks: PinHooks): Promise<string | null> {
  // ponytail: Windows has no descriptor path here, so it judges a looked-up one; GetFinalPathNameByHandle would close that.
  if (process.platform === "win32" && !hooks.fdPath) return resolved(path);
  try {
    return await (hooks.fdPath ?? kernelPath)(fh.fd);
  } catch (err) {
    throw new FileUncheckedError(path, err);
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

async function openFile(path: string): Promise<FileHandle | undefined> {
  try {
    return await open(path, OPEN_FLAGS);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "";
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    if (code === "EACCES" || code === "EPERM") throw new FileUnreadableError(path);
    if (SWAPPED_CODES.includes(code)) throw new FileChangedError();
    throw new Error(`open ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/** The open file's real path, judged; `path` must also still name that file (both exist, so they can't share an inode). */
async function judged(fh: FileHandle, path: string, st: Stats, judge: Judge, hooks: PinHooks): Promise<string> {
  if (!st.isFile() || st.nlink === 0) throw new FileChangedError();
  const real = await descriptorPath(fh, path, hooks);
  const now = resolved(path);
  if (real === null || !judge({ real, nlink: st.nlink }) || now !== real) throw new FileChangedError();
  const there = lstatSync(real, { throwIfNoEntry: false });
  if (!there || there.ino !== st.ino || there.dev !== st.dev) throw new FileChangedError();
  return real;
}

/**
 * Opens `path`, judges the open descriptor, then runs `use` on it; undefined when there is no file. FileChangedError when
 * the judge refuses, `path` names another file by now, or the file was written while `use` read it.
 */
export async function withPinned<T>(path: string, judge: Judge, use: (fh: FileHandle, st: Stats, real: string) => Promise<T>, hooks: PinHooks = {}): Promise<T | undefined> {
  hooks.beforeOpen?.();
  const fh = await openFile(path);
  if (!fh) return undefined;
  try {
    hooks.afterOpen?.();
    const st = await fh.stat();
    const out = await use(fh, st, await judged(fh, path, st, judge, hooks));
    const after = await fh.stat();
    if (after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.nlink !== st.nlink) throw new FileChangedError();
    return out;
  } finally {
    await fh.close();
  }
}

/** A file's bytes and mode, both from the one descriptor they were read through. */
export interface PinnedBytes { bytes: Buffer; mode: number }

/** The bytes of `path` through `withPinned`; FileTooLargeError past `maxBytes`. */
export async function readPinnedBytes(path: string, maxBytes: number, judge: Judge, hooks?: PinHooks): Promise<PinnedBytes | undefined> {
  const out = await withPinned(path, judge, async (fh, st) => {
    if (st.size > maxBytes) throw new FileTooLargeError(path, st.size, maxBytes);
    return { bytes: await fh.readFile(), mode: st.mode & 0o7777 };
  }, hooks);
  hooks?.afterRead?.();
  return out;
}

/** The text of `path`, read as `readPinnedBytes` does. */
export const readPinned = async (path: string, maxBytes: number, judge: Judge, hooks?: PinHooks): Promise<string | undefined> =>
  (await readPinnedBytes(path, maxBytes, judge, hooks))?.bytes.toString("utf8");
