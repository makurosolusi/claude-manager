import { chmodSync, closeSync, constants, fchmodSync, fstatSync, lchmodSync, lstatSync, openSync, readFileSync, readlinkSync } from "node:fs";
import { lstat, opendir, readdir } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { hidden } from "../machine/process.group.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { gitQuick } from "../tasks/tasks.git.ts";
import { kindOf } from "./files.serve.mime.ts";
import { STATUS_TIMEOUT_MS } from "./workspace.git.ts";
import { FileError } from "./workspace.files.ts";
import { confine, touchesGit } from "./workspace.path.ts";

// The Info panel's server side: facts about one file or folder (lstat, never following a link), an on-demand folder size
// with a cap, and chmod. Every path goes through confine(); chmod is a write, so the route behind it takes the owner's write gate.

/** A folder size stops at this many entries or after this long, and the answer says "more than". */
export const SIZE_MAX_ENTRIES = 100_000;
export const SIZE_MAX_MS = 5_000;
const AUTHOR_MAX = 80;
const MODE_MASK = 0o777;
const STATUS = { badRequest: 400, forbidden: 403, notFound: 404 } as const;

export interface FileInfo {
  path: string; name: string; type: "file" | "dir" | "symlink" | "other";
  size: number; mode: number; /** rwx string, e.g. "rw-r--r--". */ rwx: string; octal: string;
  uid: number | null; gid: number | null; owner: string | null; group: string | null;
  created: string; modified: string; accessed: string; mime: string;
  /** Where a link points (as written in the link). */ target: string | null;
  /** Git state of the item, or null when it is in no repository (or git did not answer). */ git: string | null;
  /** The last commit that changed the item; null when there is none. */ lastCommit: { author: string; at: string } | null;
  /** Items directly inside a folder. */ items: number | null;
  /** False on Windows, where permission bits cannot be set. */ canChmod: boolean;
}

/** "rw-r--r--" for a mode's low nine bits. */
export function rwxOf(mode: number): string {
  return "rwxrwxrwx".split("").map((c, i) => (mode & (1 << (8 - i)) ? c : "-")).join("");
}

/** The name for an id from an /etc/passwd or /etc/group style file; the current user comes from the OS. Null when unknown (Windows, a directory service). */
function nameOf(file: string, id: number, self?: { id: number; name: string }): string | null {
  if (self?.id === id) return self.name;
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const [name, , num] = line.split(":");
      if (name && Number(num) === id && !line.startsWith("#")) return name;
    }
  } catch {
    return null; // no such file (Windows) or unreadable: the panel then shows the number
  }
  return null;
}

function currentUser(): { uid: number; username: string; gid: number } | null {
  try {
    return userInfo();
  } catch {
    return null; // an account the OS cannot name
  }
}

/** `git status --porcelain` of one item: "clean", "untracked", "ignored", "modified" ... or null outside a repository. */
async function gitState(abs: string, isDir: boolean): Promise<string | null> {
  const p = Bun.spawn(["git", "--no-optional-locks", "-C", isDir ? abs : dirname(abs), "status", "--porcelain", "--ignored", "--", isDir ? "." : basename(abs)], { stdout: "pipe", stderr: "ignore", ...hidden() });
  const timer = setTimeout(() => p.kill(), STATUS_TIMEOUT_MS);
  try {
    const out = await new Response(p.stdout).text();
    if ((await p.exited) !== 0) return null;
    // --ignored is only needed to tell one ignored file from an untracked one; a folder's count leaves ignored entries out.
    const lines = out.split("\n").filter((l) => l && (!isDir || !l.startsWith("!!")));
    if (lines.length === 0) return "clean";
    if (isDir) return `${lines.length} changed`;
    const xy = lines[0]!.slice(0, 2);
    return xy === "??" ? "untracked" : xy === "!!" ? "ignored" : xy.includes("A") ? "added" : xy.includes("D") ? "deleted" : xy.includes("R") ? "renamed" : xy.includes("U") ? "conflict" : "modified";
  } catch {
    return null; // git missing: the panel just leaves the row out
  } finally {
    clearTimeout(timer);
  }
}

/** Author and date of the last commit that changed the item; null outside a repository, before its first commit, or when git did not answer in time. */
async function lastCommitOf(abs: string): Promise<FileInfo["lastCommit"]> {
  try {
    // Literal: the name is no pattern. The owner's `log.showSignature` would put lines of its own in front.
    const r = await gitQuick(dirname(abs), ["--literal-pathspecs", "-c", "log.showSignature=false", "log", "-1", "--format=%aI%x09%aN", "--", basename(abs)], STATUS_TIMEOUT_MS);
    const [at, name] = r.code === 0 && !r.timedOut ? r.out.split("\t") : [];
    return at && name ? { author: cleanLine(name, AUTHOR_MAX), at } : null;
  } catch {
    return null; // git missing: the panel leaves the row out, as for the state
  }
}

/** Facts about `rel` under `root`. The item itself is described (a link is a link, with its target); .git is refused like everywhere else. */
export async function fileInfo(root: string, rel: string): Promise<FileInfo> {
  if (touchesGit(rel)) throw new FileError(`${rel}: .git is not readable here`, STATUS.badRequest);
  // The item itself is located through its confined parent, so a link that leads out of the project is still shown as a link
  // (its target text only, never read); anything else gets the full confine().
  const base = rel.split(/[\\/]+/).filter(Boolean).at(-1);
  const abs = base && base !== ".." && base !== "." ? join(confine(root, dirname(rel), false), base) : confine(root, rel, false);
  let st;
  try {
    st = lstatSync(abs);
  } catch (err) {
    throw new FileError(`${rel || "."}: ${(err as NodeJS.ErrnoException).code === "ENOENT" ? "not found" : (err as Error).message}`, STATUS.notFound);
  }
  if (!st.isSymbolicLink()) confine(root, rel, false);
  const type = st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  const me = currentUser();
  const win = process.platform === "win32";
  const inside = abs !== confine(root, "", false);
  const [git, lastCommit] = await Promise.all([type === "symlink" ? null : gitState(abs, type === "dir"), inside ? lastCommitOf(abs) : null]);
  return {
    path: relative(root, abs).split("\\").join("/"), name: basename(abs), type, size: st.size,
    mode: st.mode & MODE_MASK, rwx: rwxOf(st.mode), octal: (st.mode & MODE_MASK).toString(8).padStart(3, "0"),
    uid: win ? null : st.uid, gid: win ? null : st.gid,
    owner: win ? null : nameOf("/etc/passwd", st.uid, me ? { id: me.uid, name: me.username } : undefined),
    group: win ? null : nameOf("/etc/group", st.gid),
    created: st.birthtime.toISOString(), modified: st.mtime.toISOString(), accessed: st.atime.toISOString(),
    mime: type === "dir" ? "inode/directory" : kindOf(basename(abs)).type,
    target: type === "symlink" ? readlinkSync(abs) : null,
    git, lastCommit,
    items: type === "dir" ? await countItems(abs) : null,
    canChmod: !win,
  };
}

/** Items directly inside a folder; null when it cannot be listed (mode 000 is allowed, and Info must still open to undo it). */
async function countItems(abs: string): Promise<number | null> {
  try {
    return (await readdir(abs)).filter((n) => !touchesGit(n)).length;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EACCES" || (err as NodeJS.ErrnoException).code === "EPERM") return null;
    throw err;
  }
}

export interface DirSize { bytes: number; entries: number; /** False when a cap stopped the walk: the numbers are a lower bound ("more than"). */ complete: boolean }

/** Total bytes of the files under a folder, never following links; stops at SIZE_MAX_ENTRIES entries or SIZE_MAX_MS. */
export async function dirSize(root: string, rel: string, now: () => number = Date.now, maxMs = SIZE_MAX_MS, maxEntries = SIZE_MAX_ENTRIES): Promise<DirSize> {
  if (touchesGit(rel)) throw new FileError(`${rel}: .git is not readable here`, STATUS.badRequest);
  const top = confine(root, rel, false);
  if (!lstatSync(top, { throwIfNoEntry: false })?.isDirectory()) throw new FileError(`${rel || "."}: not a folder`, STATUS.badRequest);
  const deadline = now() + maxMs;
  const out: DirSize = { bytes: 0, entries: 0, complete: true };
  // Streams each folder (opendir) so the caps apply while reading, not after a huge listing; an entry that vanishes or a folder the
  // owner cannot read is skipped, which makes the total a lower bound.
  let unreadable = false;
  const walk = async (dir: string): Promise<void> => {
    try {
      // The listing is lazy: a folder that cannot be read fails on the open or on the first step, so both are inside the try.
      for await (const e of await opendir(dir)) {
        if (out.entries >= maxEntries || now() > deadline) { out.complete = false; return; }
        if (touchesGit(e.name)) continue;
        out.entries++;
        const abs = join(dir, e.name);
        if (e.isDirectory()) await walk(abs);
        else if (e.isFile()) out.bytes += (await lstat(abs).catch(() => ({ size: 0 }))).size; // deleted while walking: counts nothing
        if (!out.complete) return;
      }
    } catch (err) {
      if (!["EACCES", "EPERM", "ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
      unreadable = true;
    }
  };
  await walk(top);
  return { ...out, complete: out.complete && !unreadable };
}

/** An octal string "644" (3 digits, no setuid/setgid/sticky) as a mode. */
export function parseMode(value: unknown): number {
  if (typeof value !== "string" || !/^[0-7]{3}$/.test(value)) throw new FileError("mode: expected three octal digits such as 644", STATUS.badRequest);
  return parseInt(value, 8);
}

const O_PATH_LINUX = 0o10000000; // not in node's constants; opens an inode without needing read permission

/**
 * Changes the bits of the very inode `st` described, never a link swapped in since. Normal case: open with O_NOFOLLOW, check
 * dev/ino against `st`, fchmod. An item the owner made unreadable (mode 000) cannot be opened: macOS then uses lchmod (never
 * follows), Linux opens it O_PATH and chmods through /proc/self/fd (the inode, not the name); elsewhere it is refused.
 */
function applyMode(abs: string, st: { dev: number | bigint; ino: number | bigint }, mode: number, platform: string): void {
  const same = (fd: number) => { const f = fstatSync(fd); return f.ino === st.ino && f.dev === st.dev; };
  let fd: number | null = null;
  try {
    fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EACCES") throw err;
  }
  if (fd !== null) {
    try {
      if (!same(fd)) throw new FileError("The item changed while it was being read", STATUS.badRequest);
      fchmodSync(fd, mode);
    } finally {
      closeSync(fd);
    }
    return;
  }
  if (platform === "darwin") return lchmodSync(abs, mode);
  if (platform !== "linux") throw new FileError("This item is unreadable, and permissions of such items can only be changed from a terminal here", STATUS.badRequest, "unreadable");
  const p = openSync(abs, constants.O_NOFOLLOW | O_PATH_LINUX);
  try {
    if (!same(p)) throw new FileError("The item changed while it was being read", STATUS.badRequest);
    chmodSync(`/proc/self/fd/${p}`, mode);
  } finally {
    closeSync(p);
  }
}

/** Sets the permission bits of `rel`; refuses Windows, the project folder itself, .git and links (the link is never followed). Returns the new info. */
export async function chmodPath(root: string, rel: string, mode: number, platform: string = process.platform): Promise<FileInfo> {
  if (platform === "win32") throw new FileError("Permissions cannot be changed on Windows: it has no Unix permission bits", STATUS.badRequest, "unsupported");
  if (!rel.replace(/[\\/.]+/g, "")) throw new FileError("path: the project folder itself cannot be changed", STATUS.badRequest);
  const abs = confine(root, rel, true);
  const st = lstatSync(abs, { throwIfNoEntry: false });
  if (!st) throw new FileError(`${rel}: not found`, STATUS.notFound);
  if (st.isSymbolicLink()) throw new FileError(`${rel}: is a link; change its target instead`, STATUS.badRequest, "symlink");
  // A FIFO, socket or device could block the open (or be something chmod should not touch): only files and folders.
  if (!st.isFile() && !st.isDirectory()) throw new FileError(`${rel}: only files and folders can be changed`, STATUS.badRequest, "special");
  try {
    applyMode(abs, st, mode, platform);
  } catch (err) {
    if (err instanceof FileError) throw err;
    const code = (err as NodeJS.ErrnoException).code;
    throw new FileError(`${rel}: cannot change permissions (${code === "EPERM" ? "only the owner of the file can" : code === "ELOOP" ? "it became a link" : code ?? (err as Error).message})`, code === "EPERM" ? STATUS.forbidden : STATUS.badRequest);
  }
  return fileInfo(root, rel);
}
