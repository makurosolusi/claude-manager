import { writeSync } from "node:fs";

/**
 * Writes all of `bytes` to `fd`. writeSync may write short without throwing (a full disk, a signal), while the caller's
 * hash is taken from memory: the file on disk must be exactly what was hashed.
 */
export function writeAll(fd: number, bytes: Uint8Array): void {
  for (let done = 0; done < bytes.byteLength; ) {
    const n = writeSync(fd, bytes, done, bytes.byteLength - done);
    if (n <= 0) throw new Error(`the disk took no more data: ${done} of ${bytes.byteLength} bytes written`);
    done += n;
  }
}
