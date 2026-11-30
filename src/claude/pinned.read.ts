import { dlopen, ptr } from "bun:ffi";
import { constants, lstatSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { HttpError } from "../server/filter.params.ts";
import { FileTooLargeError } from "./text.file.ts";

// Reads that check and read the same file: open first, then judge the open descriptor's own real path. A path that is
// looked up again can name another file by then (a link moved out, in and out again), an open descriptor can't.

const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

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

/** What the open descriptor says about itself. */
export interface Pin { real: string; nlink: number }
/** True when the open file may be read; a refusal is a FileChangedError, since callers check the path before they open it. */
export type Judge = (pin: Pin) => boolean;
/** Test hooks: before the open, and between the open and its checks. */
export interface PinHooks { beforeOpen?: () => void; afterOpen?: () => void }

/** O_NONBLOCK keeps a swapped-in pipe from hanging the open; 0 where the OS doesn't have it. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0);
/** Open failures of a path that is a loop, a socket or a pipe now (EFTYPE and EMLINK: BSD names). */
const SWAPPED_CODES = ["ELOOP", "EMLINK", "EFTYPE", "ENXIO", "EOPNOTSUPP"];

// macOS <sys/proc_info.h>: struct vnode_fdinfowithpath = proc_fileinfo (24) + vnode_info (152) + path (MAXPATHLEN).
// proc_pidfdinfo rather than fcntl(F_GETPATH): fcntl is variadic, which bun:ffi can't call on arm64.
const PROC_PIDFDVNODEPATHINFO = 2;
const VNODE_PATH_OFFSET = 176;
const VNODE_FDINFO_BYTES = 1200;
const libproc = () => dlopen("/usr/lib/libproc.dylib", { proc_pidfdinfo: { args: ["i32", "i32", "i32", "ptr", "i32"], returns: "i32" } }).symbols;
let proc: ReturnType<typeof libproc> | undefined;

/** The descriptor's real path, asked from the kernel; throws when it can't tell. */
function descriptorPath(fd: number): string | undefined {
  if (process.platform === "linux") return readlinkSync(`/proc/self/fd/${fd}`);
  if (process.platform !== "darwin") return undefined;
  const buf = Buffer.alloc(VNODE_FDINFO_BYTES);
  proc ??= libproc();
  const n = proc.proc_pidfdinfo(process.pid, fd, PROC_PIDFDVNODEPATHINFO, ptr(buf), buf.length);
  const path = buf.toString("utf8", VNODE_PATH_OFFSET, buf.indexOf(0, VNODE_PATH_OFFSET));
  if (n !== VNODE_FDINFO_BYTES || !path) throw new Error("proc_pidfdinfo gave no path for an open file");
  return path;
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
function judged(fh: FileHandle, path: string, st: Stats, judge: Judge): string {
  if (!st.isFile() || st.nlink === 0) throw new FileChangedError();
  const now = resolved(path);
  // ponytail: Windows has no descriptor path here, so it judges a looked-up one; GetFinalPathNameByHandle would close that.
  const real = descriptorPath(fh.fd) ?? now;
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
    const out = await use(fh, st, judged(fh, path, st, judge));
    const after = await fh.stat();
    if (after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.nlink !== st.nlink) throw new FileChangedError();
    return out;
  } finally {
    await fh.close();
  }
}

/** The text of `path` through `withPinned`; FileTooLargeError past `maxBytes`. */
export const readPinned = (path: string, maxBytes: number, judge: Judge, hooks?: PinHooks): Promise<string | undefined> =>
  withPinned(path, judge, (fh, st) => {
    if (st.size > maxBytes) throw new FileTooLargeError(path, st.size, maxBytes);
    return fh.readFile("utf8");
  }, hooks);
