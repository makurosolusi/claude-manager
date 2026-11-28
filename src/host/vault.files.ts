import {
  chmodSync, closeSync, copyFileSync, fsyncSync, mkdirSync, openSync, readdirSync, readSync, statSync, truncateSync,
} from "node:fs";
import { join } from "node:path";

// File-level helpers of the transcript vault (vault.ts owns the meta and the copy/restore flow).

export const ensureDir = (dir: string) => (mkdirSync(dir, { recursive: true, mode: 0o700 }), chmodSync(dir, 0o700));

export function readRange(path: string, start: number, length: number): Buffer {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** fsync of a file by path, so a rename of it lands only after its bytes are on disk. */
export function fsyncFile(path: string): void {
  const fd = openSync(path, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** fsync of a directory so a rename in it survives a crash; cheap on darwin and linux, skipped on windows (dirs can't be opened). */
export function fsyncDir(dir: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Makes the copy match what the meta recorded: a crash between the append and the meta write leaves bytes the meta
 * doesn't know, and appending the same source bytes again would duplicate them. Returns the offset to append from;
 * a copy shorter than the meta says (or missing) gives its own size.
 */
export function settleCopy(copy: string, offset: number): number {
  const st = statSync(copy, { throwIfNoEntry: false });
  if (!st) return 0;
  if (st.size > offset) truncateSync(copy, offset);
  return Math.min(offset, st.size);
}

/**
 * Copies the `.jsonl` files of `from` into `to` (created on demand) where `to` lacks them or holds a smaller one; a
 * larger copy is never overwritten by a smaller source. A missing `from` is nothing to do. Returns the copied count.
 */
export function syncJsonlDir(from: string, to: string): number {
  let names: string[];
  try {
    names = readdirSync(from).filter((n) => n.endsWith(".jsonl"));
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return 0;
    throw new Error(`list ${from}: ${(err as Error).message}`, { cause: err });
  }
  if (names.length > 0) ensureDir(to);
  let copied = 0;
  for (const name of names) {
    const src = join(from, name);
    const dst = join(to, name);
    try {
      const have = statSync(dst, { throwIfNoEntry: false });
      if (have && have.size >= statSync(src).size) continue;
      copyFileSync(src, dst);
      chmodSync(dst, 0o600);
      copied++;
    } catch (err) {
      throw new Error(`copy ${src} to ${dst}: ${(err as Error).message}`, { cause: err });
    }
  }
  return copied;
}
