import { closeSync, existsSync, fsyncSync, linkSync, openSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Prefix of the name a replaced executable is kept under: `<target>.old-<ms>` (Windows moves it there, macOS hard-links it). */
const OLD_TAG = ".old-";
/** How many later milliseconds are tried when a kept name is already taken. */
const NAME_TRIES = 100;
const LSOF = "/usr/sbin/lsof";
const LSOF_TIMEOUT_MS = 5_000;
/**
 * Windows refuses to delete a running .exe (EBUSY or EPERM); those copies are swept on a later replace. Bun's
 * non-recursive rm maps any errno it doesn't list, EPERM included, to EFAULT (oven-sh/bun#48811, map_rm_errno_narrow),
 * so a running .exe surfaces as "EFAULT: bad address in system call argument". Remove EFAULT once that is fixed.
 */
const BUSY = new Set(["EBUSY", "EPERM", "EACCES", "EFAULT"]);

const warnToStderr = (msg: string) => console.error(`warning: ${msg}`);

/**
 * Whether a process may still use the file. macOS lets a running program be deleted, so this asks first; only lsof's
 * plain "nobody" (exit 1, no output at all) counts as no. A failure, a timeout or a missing lsof keeps the file.
 */
export function inUseByLsof(path: string, lsof: string = LSOF, timeoutMs: number = LSOF_TIMEOUT_MS): boolean {
  try {
    const p = Bun.spawnSync([lsof, "-t", "--", path], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
    return !(p.exitCode === 1 && p.stdout.length === 0 && p.stderr.length === 0);
  } catch {
    return true; // lsof could not be started: unknown, so the file stays for a later sweep
  }
}

/**
 * Deletes the `<target>.old-*` copies left by earlier replaces (macOS and Windows; Linux keeps none). Best effort: a
 * copy still running stays for next time, and any other failure is logged, never thrown, because the replace itself has
 * already happened or not yet started.
 */
export function sweepOldCopies(target: string, platform: string = process.platform, io: ReplaceIo = {}): void {
  if (platform !== "win32" && platform !== "darwin") return;
  const warn = io.warn ?? warnToStderr;
  const rm = io.rm ?? rmSync;
  // Windows refuses the delete of a running program by itself.
  const inUse = platform === "darwin" ? (io.inUse ?? inUseByLsof) : () => false;
  const dir = dirname(target);
  const prefix = `${basename(target)}${OLD_TAG}`;
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(prefix));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return; // no folder yet (nothing installed): nothing was kept
    return warn(`could not list ${dir} for old copies of ${basename(target)}: ${(err as Error).message}`);
  }
  for (const name of names) {
    if (inUse(join(dir, name))) continue;
    try {
      rm(join(dir, name), { force: true });
    } catch (err) {
      if (!BUSY.has((err as NodeJS.ErrnoException).code ?? "")) warn(`could not remove the old executable ${join(dir, name)}: ${(err as Error).message}`);
    }
  }
}

/** Test seams: where warnings go (stderr), the rename, delete and hard link used, the sync to disk and the lsof question. */
export interface ReplaceIo { warn?: (msg: string) => void; rename?: (from: string, to: string) => void; rm?: (path: string, opts: { force: boolean }) => void; sync?: (path: string) => void; link?: (from: string, to: string) => void; inUse?: (path: string) => boolean }

/**
 * Hard-links the target to a kept name; undefined when there is no target or the link failed (a warning, never an error).
 * macOS needs it: once a running program's file has no name left, its signature check fails (-67034).
 */
function keepRunningFile(target: string, warn: (msg: string) => void, link: (from: string, to: string) => void = linkSync): string | undefined {
  if (!existsSync(target)) return undefined;
  const now = Date.now();
  for (let n = 0; ; n++) {
    const kept = `${target}${OLD_TAG}${now + n}`;
    try {
      link(target, kept);
      return kept;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST" && n < NAME_TRIES) continue;
      warn(`could not keep the old ${basename(target)} as ${kept}, a program still running from it may stop working until restarted: ${(err as Error).message}`);
      return undefined;
    }
  }
}

/** Writes `path` (a file, or a folder's list of names) through to the disk. */
function syncToDisk(path: string, platform: string): void {
  // Windows only syncs a handle open for writing; elsewhere reading is enough and leaves the signed file as it is.
  const fd = openSync(path, platform === "win32" ? "r+" : "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Atomically puts `tmp` in place of `target` (same folder). Linux: one rename, a running copy keeps its inode.
 * macOS: the old file is first hard-linked to `<target>.old-<ms>`, so a running copy keeps a name on disk, then the
 * same one rename; kept files nothing runs from are swept.
 * Windows can't rename over a running .exe, but can rename the running file aside (spike S3), so the old file moves to
 * `<target>.old-<ms>` and the new one goes in right after (nothing else runs between the two renames); on failure the
 * old file is moved back, and an error names both causes if that fails too.
 * The new file is synced to disk first, and the folder after (Windows can't sync one): a power cut right after leaves
 * the old program or the new one, never an empty file. Best effort: a disk that can't sync only gets a warning.
 */
export function replaceExecutable(tmp: string, target: string, platform: string = process.platform, io: ReplaceIo = {}): void {
  const warn = io.warn ?? warnToStderr;
  const rename = io.rename ?? renameSync;
  const sync = (path: string) => {
    try {
      (io.sync ?? ((p) => syncToDisk(p, platform)))(path);
    } catch (err) {
      // A missing file is the rename's error to report.
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") warn(`could not sync ${path} to disk: ${(err as Error).message}`);
    }
  };
  sync(tmp);
  const sweep = () => sweepOldCopies(target, platform, io);
  sweep();
  if (platform !== "win32") {
    const kept = platform === "darwin" ? keepRunningFile(target, warn, io.link) : undefined;
    try {
      rename(tmp, target);
    } catch (err) {
      if (kept) {
        try {
          (io.rm ?? rmSync)(kept, { force: true }); // the target is still that file, so nothing is lost
        } catch (left) {
          warn(`could not remove ${kept} after the failed replace of ${target}: ${(left as Error).message}`);
        }
      }
      throw err;
    }
    sync(dirname(target));
    return sweep();
  }
  const old = existsSync(target) ? `${target}${OLD_TAG}${Date.now()}` : undefined;
  if (old) rename(target, old);
  try {
    rename(tmp, target);
  } catch (err) {
    const cause = `replace ${target} with ${tmp}: ${(err as Error).message}`;
    if (old) {
      try {
        rename(old, target);
      } catch (back) {
        throw new AggregateError([err, back], `${cause}; moving the old executable back from ${old} also failed: ${(back as Error).message}`);
      }
    }
    throw new Error(cause, { cause: err });
  }
  if (old) sweep(); // gone now unless it is still running
}
