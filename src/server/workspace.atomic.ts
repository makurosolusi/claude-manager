import { closeSync, fsyncSync, linkSync, openSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { realPath } from "../storage/path.real.ts";

/**
 * Writes `bytes` to a temp file next to `target`, then renames it into place, so a crash mid-save leaves the old file whole.
 * An existing file keeps its mode, and a symlink to a file is written through (the caller already confined its real location).
 * `exclusive` refuses to replace an existing file (EEXIST) by linking the finished temp file instead of renaming it.
 */
export function atomicWrite(target: string, bytes: Uint8Array, opts: { exclusive?: boolean; mode?: number } = {}): void {
  let dest = target;
  let mode = opts.mode ?? 0o644;
  if (!opts.exclusive) {
    try {
      dest = realPath(target);
      mode = statSync(dest).mode & 0o7777;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  const tmp = join(dirname(dest), `.cm-${crypto.randomUUID().slice(0, 12)}.tmp`); // fixed length: a 250-character file name must still save
  try {
    const fd = openSync(tmp, "wx", mode);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (opts.exclusive) linkSync(tmp, dest);
    else renameSync(tmp, dest);
  } finally {
    rmSync(tmp, { force: true });
  }
}
