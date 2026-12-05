import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Prefix of the name a replaced Windows executable is moved aside to: `<target>.old-<ms>`. */
const OLD_TAG = ".old-";
/** Windows refuses to delete a running .exe; those copies are swept on a later replace. */
const BUSY = new Set(["EBUSY", "EPERM", "EACCES"]);

/** Deletes the `<target>.old-*` copies left by earlier replaces; one still running stays for next time. */
function sweepOld(target: string): void {
  const dir = dirname(target);
  const prefix = `${basename(target)}${OLD_TAG}`;
  for (const name of readdirSync(dir).filter((n) => n.startsWith(prefix))) {
    try {
      rmSync(join(dir, name), { force: true });
    } catch (err) {
      if (!BUSY.has((err as NodeJS.ErrnoException).code ?? "")) throw new Error(`remove the old executable ${join(dir, name)}: ${(err as Error).message}`, { cause: err });
    }
  }
}

/**
 * Atomically puts `tmp` in place of `target` (same folder). POSIX: one rename, a running copy keeps its inode.
 * Windows can't rename over a running .exe, but can rename the running file aside (spike S3), so the old file moves to
 * `<target>.old-<ms>` first; on failure it is moved back.
 */
export function replaceExecutable(tmp: string, target: string, platform: string = process.platform): void {
  if (platform !== "win32") return renameSync(tmp, target);
  sweepOld(target);
  const old = existsSync(target) ? `${target}${OLD_TAG}${Date.now()}` : undefined;
  if (old) renameSync(target, old);
  try {
    renameSync(tmp, target);
  } catch (err) {
    if (old) renameSync(old, target);
    throw new Error(`replace ${target} with ${tmp}: ${(err as Error).message}`, { cause: err });
  }
  if (old) sweepOld(target); // gone now unless it is still running
}
