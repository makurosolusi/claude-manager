import { readFileSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";

// How much memory the machine can still give out. os.freemem() is wrong on macOS (about 1% while 60% is available:
// the rest is cache the system hands back at once), so macOS reads vm_stat and Linux reads MemAvailable.
// The PreToolUse hook is a new process per call, so the reading is cached on disk too: one vm_stat per 30 s, not per call.

/** How long a reading is reused, in ms. */
export const MEMORY_CACHE_MS = 30_000;

/** Available bytes from `vm_stat` output: free + inactive + speculative + purgeable pages, or null when it does not parse. */
export function parseVmStat(text: string): number | null {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!size) return null;
  let pages = 0;
  for (const name of ["free", "inactive", "speculative", "purgeable"]) {
    const n = Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, "m").exec(text)?.[1]);
    if (Number.isNaN(n)) return null;
    pages += n;
  }
  return pages * size;
}

/** Available bytes from `/proc/meminfo` (MemAvailable, in kB), or null when the line is missing. */
export function parseMeminfo(text: string): number | null {
  const kb = /^MemAvailable:\s+(\d+)\s*kB/m.exec(text)?.[1];
  return kb ? Number(kb) * 1024 : null;
}

export interface MemoryDeps {
  platform: string;
  /** Output of `vm_stat`. */
  vmStat: () => string;
  /** Contents of `/proc/meminfo`. */
  meminfo: () => string;
  now: () => number;
  /** Where the reading is cached between processes; "" = no disk cache. */
  cachePath: string;
}

const real = (): MemoryDeps => ({
  platform: process.platform,
  vmStat: () => Bun.spawnSync(["/usr/bin/vm_stat"]).stdout.toString(),
  meminfo: () => readFileSync("/proc/meminfo", "utf8"),
  now: Date.now,
  cachePath: join(appDir(), "machine-memory.json"),
});

let memo: { at: number; bytes: number } | null = null;

/** Forgets the cached reading (tests). */
export const resetMemoryCache = () => { memo = null; };

function readCached(d: MemoryDeps): number | null {
  if (memo && d.now() - memo.at < MEMORY_CACHE_MS) return memo.bytes;
  if (!d.cachePath) return null;
  try {
    const c = JSON.parse(readFileSync(d.cachePath, "utf8")) as { at?: number; bytes?: number };
    if (typeof c.at === "number" && typeof c.bytes === "number" && d.now() - c.at < MEMORY_CACHE_MS && c.at <= d.now()) return c.bytes;
  } catch {
    return null; // no cache yet or a torn file: read the machine again
  }
  return null;
}

function measure(d: MemoryDeps): number {
  const read = d.platform === "darwin" ? () => parseVmStat(d.vmStat()) : d.platform === "linux" ? () => parseMeminfo(d.meminfo()) : () => null;
  try {
    return read() ?? freemem();
  } catch {
    return freemem(); // vm_stat or /proc missing: the plain reading beats none
  }
}

/** Bytes of memory available to new work, cached for `MEMORY_CACHE_MS`. */
export function availableMemory(deps: Partial<MemoryDeps> = {}): number {
  const d = { ...real(), ...deps };
  const hit = readCached(d);
  if (hit !== null) return hit;
  const bytes = measure(d);
  memo = { at: d.now(), bytes };
  if (d.cachePath) saveCache(d.cachePath, memo);
  return bytes;
}

/** Writes the disk cache; false when it cannot (it is only a speed-up, the in-process one still holds). */
function saveCache(path: string, value: { at: number; bytes: number }): boolean {
  try {
    writeFileSync(path, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
