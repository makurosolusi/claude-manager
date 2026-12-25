import { closeSync, constants, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { versionDir } from "../toolbox/store.paths.ts";
import { MAX_FILE_BYTES, MAX_FILES, MAX_TOTAL_BYTES } from "../toolbox/store.schema.ts";

// What is on disk for one version, for the audit page: also when it was changed and the store refuses to load it.
// Reads only, follows no link, and never reads more than the store would have written.

const MAX_ENTRIES = 200;
const MAX_DEPTH = 4;

export interface DiskFile { path: string; bytes: Buffer; whole: boolean }
/** `odd`: something is there that the store never writes, so it must not be loaded whole. */
export interface DiskVersion { files: DiskFile[]; odd: boolean; more: boolean }

const warned = new Set<string>();

/** The page reads the toolbox at every load: each distinct problem is logged once per process. */
export function warnOnce(line: string): void {
  if (warned.has(line)) return;
  warned.add(line);
  console.warn(line);
}

function head(path: string, size: number): Buffer {
  // O_NONBLOCK: a pipe swapped in after the check must not hang the server. Windows has neither flag.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const out = Buffer.alloc(Math.min(size, MAX_FILE_BYTES));
    let got = 0;
    for (let n = -1; n !== 0 && got < out.length; got += n) n = readSync(fd, out, got, out.length - got, got);
    return out.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

export function readDiskVersion(id: string, version: number): DiskVersion {
  const out: DiskVersion = { files: [], odd: false, more: false };
  let entries = 0;
  let total = 0;
  const walk = (dir: string, prefix: string, depth: number): void => {
    for (const name of readdirSync(join(dir, prefix)).sort()) {
      if (++entries > MAX_ENTRIES) {
        out.odd = out.more = true;
        return;
      }
      const path = prefix ? `${prefix}/${name}` : name;
      const info = lstatSync(join(dir, path));
      if (info.isDirectory() && depth < MAX_DEPTH) walk(dir, path, depth + 1);
      else if (!info.isFile()) out.odd = true;
      else if (name === ".DS_Store") continue;
      else if (out.files.length >= MAX_FILES + 2) out.odd = out.more = true;
      else {
        const bytes = head(join(dir, path), info.size);
        total += info.size;
        if (info.size > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) out.odd = true;
        out.files.push({ path, bytes, whole: bytes.length === info.size });
      }
    }
  };
  try {
    walk(versionDir(id, version), "", 1);
  } catch (err) {
    warnOnce(`tools: reading ${id} v${version}: ${(err as Error).message}`);
    out.odd = true;
  }
  return out;
}
