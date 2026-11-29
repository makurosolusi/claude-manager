import { chmod, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

const MODE_MASK = 0o7777;

/** The file a path names: a symlink resolves to its target, a path that does not exist yet stays as it is. */
async function realTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return path;
    throw new Error(`resolve ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Writes `text` to a Claude Code settings file atomically, so a crash never leaves it truncated: resolves a symlink first
 * (the link stays, its target is replaced), writes a tmp file in the target's dir with the target's mode, then renames.
 */
export async function writeSettingsAtomic(path: string, text: string): Promise<void> {
  const real = await realTarget(path);
  // Unique per call: two writes of one file in flight in this process must not share (and delete) one tmp file.
  const tmp = join(dirname(real), `.${basename(real)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  try {
    const existing = await stat(real).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return null;
      throw err;
    });
    await Bun.write(tmp, text);
    if (existing) await chmod(tmp, existing.mode & MODE_MASK);
    await rename(tmp, real);
  } catch (err) {
    await rm(tmp, { force: true });
    throw new Error(`write ${path}: ${(err as Error).message}`, { cause: err });
  }
}
