import { closeSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Prefix of the name a replaced Windows executable is moved aside to: `<target>.old-<ms>`. */
const OLD_TAG = ".old-";
/**
 * Windows refuses to delete a running .exe (EBUSY or EPERM); those copies are swept on a later replace. Bun's
 * non-recursive rm maps any errno it doesn't list, EPERM included, to EFAULT (oven-sh/bun#48811, map_rm_errno_narrow),
 * so a running .exe surfaces as "EFAULT: bad address in system call argument". Remove EFAULT once that is fixed.
 */
const BUSY = new Set(["EBUSY", "EPERM", "EACCES", "EFAULT"]);

/**
 * Deletes the `<target>.old-*` copies left by earlier replaces. Best effort: a copy still running stays for next time,
 * and any other failure is logged, never thrown, because the replace itself has already happened or not yet started.
 */
function sweepOld(target: string, warn: (msg: string) => void, rm: ReplaceIo["rm"] = rmSync): void {
  const dir = dirname(target);
  const prefix = `${basename(target)}${OLD_TAG}`;
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(prefix));
  } catch (err) {
    return warn(`could not list ${dir} for old copies of ${basename(target)}: ${(err as Error).message}`);
  }
  for (const name of names) {
    try {
      rm(join(dir, name), { force: true });
    } catch (err) {
      if (!BUSY.has((err as NodeJS.ErrnoException).code ?? "")) warn(`could not remove the old executable ${join(dir, name)}: ${(err as Error).message}`);
    }
  }
}

/** Test seams: where warnings go (stderr), the rename used (renameSync), the delete used (rmSync) and the sync to disk. */
export interface ReplaceIo { warn?: (msg: string) => void; rename?: (from: string, to: string) => void; rm?: (path: string, opts: { force: boolean }) => void; sync?: (path: string) => void }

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
 * Atomically puts `tmp` in place of `target` (same folder). POSIX: one rename, a running copy keeps its inode.
 * Windows can't rename over a running .exe, but can rename the running file aside (spike S3), so the old file moves to
 * `<target>.old-<ms>` and the new one goes in right after (nothing else runs between the two renames); on failure the
 * old file is moved back, and an error names both causes if that fails too.
 * The new file is synced to disk first, and the folder after (Windows can't sync one): a power cut right after leaves
 * the old program or the new one, never an empty file. Best effort: a disk that can't sync only gets a warning.
 */
export function replaceExecutable(tmp: string, target: string, platform: string = process.platform, io: ReplaceIo = {}): void {
  const warn = io.warn ?? ((msg: string) => console.error(`warning: ${msg}`));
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
  if (platform !== "win32") {
    rename(tmp, target);
    return sync(dirname(target));
  }
  sweepOld(target, warn, io.rm);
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
  if (old) sweepOld(target, warn, io.rm); // gone now unless it is still running
}
