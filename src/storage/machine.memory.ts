import { readFileSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { Pressure } from "../server/machine.types.ts";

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
  /** Output of `sysctl -n kern.memorystatus_vm_pressure_level` (macOS). */
  pressure: () => string;
  /** Contents of `/proc/meminfo`. */
  meminfo: () => string;
  now: () => number;
  /** Where the reading is cached between processes; "" = no disk cache. */
  cachePath: string;
}

const real = (): MemoryDeps => ({
  platform: process.platform,
  vmStat: () => Bun.spawnSync(["/usr/bin/vm_stat"]).stdout.toString(),
  pressure: () => Bun.spawnSync(["/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level"]).stdout.toString(),
  meminfo: () => readFileSync("/proc/meminfo", "utf8"),
  now: Date.now,
  cachePath: join(appDir(), "machine-memory.json"),
});

interface Reading { at: number; bytes: number; pressure?: Pressure }
let memo: Reading | null = null;

const DARWIN_LEVELS: Record<string, Pressure> = { "1": "normal", "2": "warning", "4": "critical" };

/** macOS memory-pressure level from the sysctl output; "unknown" when it does not parse. */
export const parsePressure = (text: string): Pressure => DARWIN_LEVELS[text.trim()] ?? "unknown";

/** Forgets the cached reading (tests). */
export const resetMemoryCache = () => { memo = null; };

function readCached(d: MemoryDeps): Reading | null {
  if (memo && d.now() - memo.at < MEMORY_CACHE_MS) return memo;
  if (!d.cachePath) return null;
  try {
    const c = JSON.parse(readFileSync(d.cachePath, "utf8")) as Partial<Reading>;
    if (typeof c.at === "number" && typeof c.bytes === "number" && d.now() - c.at < MEMORY_CACHE_MS && c.at <= d.now()) return { at: c.at, bytes: c.bytes, pressure: c.pressure };
  } catch {
    return null; // no cache yet or a torn file: read the machine again
  }
  return null;
}

function measure(d: MemoryDeps): Reading {
  const read = d.platform === "darwin" ? () => parseVmStat(d.vmStat()) : d.platform === "linux" ? () => parseMeminfo(d.meminfo()) : () => null;
  let bytes: number;
  try {
    bytes = read() ?? freemem();
  } catch {
    bytes = freemem(); // vm_stat or /proc missing: the plain reading beats none
  }
  let pressure: Pressure = "unknown";
  if (d.platform === "darwin") {
    try {
      pressure = parsePressure(d.pressure());
    } catch {
      pressure = "unknown"; // sysctl missing: the available bytes still brake
    }
  }
  return { at: d.now(), bytes, pressure };
}

function reading(deps: Partial<MemoryDeps>): Reading {
  const d = { ...real(), ...deps };
  const hit = readCached(d);
  if (hit) return hit;
  const fresh = measure(d);
  memo = fresh;
  if (d.cachePath) saveCache(d.cachePath, fresh);
  return fresh;
}

/** Bytes of memory available to new work, cached for `MEMORY_CACHE_MS`. */
export const availableMemory = (deps: Partial<MemoryDeps> = {}): number => reading(deps).bytes;

/** OS memory pressure, read with the available bytes and cached with them (no extra process per call); "unknown" off macOS or when unreadable. */
export const memoryPressure = (deps: Partial<MemoryDeps> = {}): Pressure => reading(deps).pressure ?? "unknown";

/** Writes the disk cache; false when it cannot (it is only a speed-up, the in-process one still holds). */
function saveCache(path: string, value: Reading): boolean {
  try {
    writeFileSync(path, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
