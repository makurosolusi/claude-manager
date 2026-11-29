import { stat, statfs as fsStatfs } from "node:fs/promises";
import { cpus, homedir, loadavg, tmpdir, totalmem } from "node:os";
import { basename, dirname } from "node:path";
import { appDir, claudeDir } from "../app.paths.ts";
import type { DiskFree, Pressure, SystemView } from "../server/machine.types.ts";
import { displayPath, maskHome } from "./disk.walk.ts";

/** Runs a command and returns stdout; rejects on a non-zero exit or timeout. Injectable for tests. */
export type Runner = (argv: string[]) => Promise<string>;
type RootName = DiskFree["roots"][number];
/** One measured root before grouping; `key` identifies the volume, `path` is shown. */
export interface DiskSample { root: RootName; path: string; key: string; totalBytes: number; freeBytes: number; mount?: string }
/** What `getSystem` can swap out in tests. */
export interface SystemOpts {
  now?: () => number;
  run?: Runner;
  platform?: string;
  readText?: (path: string) => Promise<string>;
  statfs?: typeof fsStatfs;
}

/** Spawned tools are killed after this long. */
export const SPAWN_TIMEOUT_MS = 2000;
/** The view is reused for this long, so a polling page costs one sample per window. */
export const SYSTEM_CACHE_MS = 2000;
const KIB = 1024;
const UNIT_BYTES: Record<string, number> = { K: KIB, M: KIB ** 2, G: KIB ** 3, T: KIB ** 4 };
// Linux PSI `some avg10` percentages from the spec.
const PSI_WARNING = 10;
const PSI_CRITICAL = 40;
// macOS kern.memorystatus_vm_pressure_level values.
const DARWIN_LEVELS: Record<string, Pressure> = { "1": "normal", "2": "warning", "4": "critical" };

/** Default runner: minimal env (PATH, LC_ALL=C), 2 s timeout. */
export const spawnRunner: Runner = async (argv) => {
  const proc = Bun.spawn(argv, { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "pipe", timeout: SPAWN_TIMEOUT_MS });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(proc.signalCode ? `killed by ${proc.signalCode} (timeout ${SPAWN_TIMEOUT_MS}ms)` : `exit ${code}: ${err.trim().slice(0, 200)}`);
  return out;
};

const pagesOf = (text: string, name: string): number => Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0);

/** Available bytes from `vm_stat`: (free + inactive + speculative + purgeable) pages; null if unreadable. */
export function parseVmStat(text: string): number | null {
  const size = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!size || !/^Pages free:/m.test(text)) return null;
  return (pagesOf(text, "free") + pagesOf(text, "inactive") + pagesOf(text, "speculative") + pagesOf(text, "purgeable")) * size;
}

/** `vm.swapusage` ("total = 2048.00M  used = 1024.50M ...") to bytes; null if unreadable. */
export function parseSwapUsage(text: string): { totalBytes: number; usedBytes: number } | null {
  const grab = (k: string) => {
    const m = new RegExp(`${k} = ([\\d.]+)([KMGT])`).exec(text);
    return m ? Math.round(Number(m[1]) * UNIT_BYTES[m[2]!]!) : null;
  };
  const totalBytes = grab("total");
  const usedBytes = grab("used");
  return totalBytes === null || usedBytes === null ? null : { totalBytes, usedBytes };
}

/** `/proc/meminfo` to bytes; swap fields are null when the file lacks them. */
export function parseMeminfo(text: string): { availableBytes: number | null; swapTotalBytes: number | null; swapFreeBytes: number | null } {
  const kb = (k: string) => {
    const m = new RegExp(`^${k}:\\s+(\\d+)\\s*kB`, "m").exec(text);
    return m ? Number(m[1]) * KIB : null;
  };
  return { availableBytes: kb("MemAvailable"), swapTotalBytes: kb("SwapTotal"), swapFreeBytes: kb("SwapFree") };
}

/** Linux `/proc/pressure/memory` (`some avg10=`) to a level; "unknown" when missing or malformed. */
export function parsePressure(text: string | null): Pressure {
  const v = text ? Number(/^some .*?avg10=([\d.]+)/m.exec(text)?.[1]) : NaN;
  if (!Number.isFinite(v)) return "unknown";
  return v >= PSI_CRITICAL ? "critical" : v >= PSI_WARNING ? "warning" : "normal";
}

/** macOS sysctl level ("1"/"2"/"4") to a level. */
export const parseDarwinPressure = (text: string): Pressure => DARWIN_LEVELS[text.trim()] ?? "unknown";

/** `df -kP` last row to a sample; `mount` is the volume key. Null if the output has no data row. */
export function parseDf(text: string): { mount: string; totalBytes: number; freeBytes: number } | null {
  const f = text.trim().split("\n").at(-1)?.trim().split(/\s+/) ?? [];
  const total = Number(f[1]);
  const free = Number(f[3]);
  if (f.length < 6 || !Number.isFinite(total) || !Number.isFinite(free)) return null;
  return { mount: f.slice(5).join(" "), totalBytes: total * KIB, freeBytes: free * KIB };
}

// ponytail: statfs has no mount point, so a statfs group is shown under its shortest root; read `df` for real mount names if that confuses.
/** A volume label that never shows an absolute path: `~/…` under HOME, `/` for the root volume, else the basename. */
export function diskLabel(path: string): string {
  const shown = displayPath(path);
  return shown.startsWith("~") || shown === "/" ? shown : basename(shown) || "/";
}

/** Groups samples by volume key; the roots of a volume are listed once, its label is the shortest `~` path, else the shortest path. */
export function groupDisks(samples: DiskSample[]): DiskFree[] {
  const by = new Map<string, DiskSample[]>();
  for (const s of samples) by.set(s.key, [...(by.get(s.key) ?? []), s]);
  const label = (g: DiskSample[]) => {
    const shown = g.map((s) => diskLabel(s.mount ?? s.path)).sort((a, b) => a.length - b.length);
    return shown.find((l) => l.startsWith("~")) ?? shown[0]!;
  };
  return [...by.values()].map((g) => ({
    mount: label(g),
    totalBytes: g[0]!.totalBytes,
    freeBytes: g[0]!.freeBytes,
    roots: [...new Set(g.map((s) => s.root))],
  }));
}

async function sampleRoot(root: RootName, path: string, o: Required<Pick<SystemOpts, "run" | "statfs">>, errors: string[]): Promise<DiskSample | null> {
  // A root that was never created (fresh app dir) lives on the volume of its nearest existing parent.
  let at = path;
  try {
    while (dirname(at) !== at && !(await stat(at).then(() => true, () => false))) at = dirname(at);
    const [fs, st] = await Promise.all([o.statfs(at), stat(at)]);
    return { root, path, key: `dev:${st.dev}`, totalBytes: Number(fs.blocks) * Number(fs.bsize), freeBytes: Number(fs.bavail) * Number(fs.bsize) };
  } catch (e) {
    try {
      const df = parseDf(await o.run(["df", "-kP", at]));
      if (df) return { root, path, key: `df:${df.mount}`, mount: df.mount, totalBytes: df.totalBytes, freeBytes: df.freeBytes };
      errors.push(`disk ${root}: df output not understood`);
    } catch (e2) {
      errors.push(`disk ${root}: statfs failed (${(e as Error).message}) and df failed (${(e2 as Error).message})`);
    }
    return null;
  }
}

async function memory(platform: string, o: Required<Pick<SystemOpts, "run" | "readText">>, errors: string[]): Promise<SystemView["mem"]> {
  const mem: SystemView["mem"] = { totalBytes: totalmem(), availableBytes: null, pressure: "unknown", swapUsedBytes: null, swapTotalBytes: null };
  const attempt = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try { return await fn(); } catch (e) { errors.push(`${what}: ${(e as Error).message}`); return null; }
  };
  if (platform === "darwin") {
    const [vm, level, swap] = await Promise.all([
      attempt("vm_stat", () => o.run(["vm_stat"])),
      attempt("sysctl pressure", () => o.run(["sysctl", "-n", "kern.memorystatus_vm_pressure_level"])),
      attempt("sysctl swap", () => o.run(["sysctl", "-n", "vm.swapusage"])),
    ]);
    const avail = vm === null ? null : parseVmStat(vm);
    if (vm !== null && avail === null) errors.push("vm_stat: output not understood");
    mem.availableBytes = avail;
    if (level !== null) mem.pressure = parseDarwinPressure(level);
    const sw = swap === null ? null : parseSwapUsage(swap);
    if (sw) { mem.swapTotalBytes = sw.totalBytes; mem.swapUsedBytes = sw.usedBytes; }
  } else if (platform === "linux") {
    const [info, psi] = await Promise.all([attempt("/proc/meminfo", () => o.readText("/proc/meminfo")), o.readText("/proc/pressure/memory").catch(() => null)]);
    const m = info === null ? null : parseMeminfo(info);
    mem.availableBytes = m?.availableBytes ?? null;
    if (m?.swapTotalBytes != null && m.swapFreeBytes != null) { mem.swapTotalBytes = m.swapTotalBytes; mem.swapUsedBytes = m.swapTotalBytes - m.swapFreeBytes; }
    mem.pressure = parsePressure(psi);
  }
  return mem;
}

// The promise is cached, so callers that arrive while a sample is running share it instead of spawning another set of tools.
let cached: { at: number; view: Promise<SystemView>; settled: boolean } | null = null;
/** Drops the 2 s cache (tests only). */
export const resetSystemCache = () => { cached = null; };

/** CPU, load, memory, pressure and free disk per volume; cached for 2 s, one sample in flight at a time. Never throws: failures land in `errors`. */
export function getSystem(opts: SystemOpts = {}): Promise<SystemView> {
  const now = opts.now ?? Date.now;
  if (cached && (!cached.settled || now() - cached.at < SYSTEM_CACHE_MS)) return cached.view;
  const entry = { at: now(), view: sample(opts, now), settled: false };
  const done = () => { entry.settled = true; };
  entry.view.then(done, done);
  cached = entry;
  return entry.view;
}

async function sample(opts: SystemOpts, now: () => number): Promise<SystemView> {
  const platform = opts.platform ?? process.platform;
  const run = opts.run ?? spawnRunner;
  const readText = opts.readText ?? ((p: string) => Bun.file(p).text());
  const errors: string[] = [];
  const roots: [RootName, string][] = [["home", process.env.HOME || homedir()], ["claude", claudeDir()], ["claude-manager", appDir()], ["temp", tmpdir()]];
  const [mem, samples] = await Promise.all([
    memory(platform, { run, readText }, errors),
    Promise.all(roots.map(([r, p]) => sampleRoot(r, p, { run, statfs: opts.statfs ?? fsStatfs }, errors))),
  ]);
  const [l1 = 0, l5 = 0, l15 = 0] = loadavg();
  const view: SystemView = {
    platform: platform === "darwin" || platform === "linux" ? platform : "other",
    cpus: cpus().length,
    load: [l1, l5, l15],
    mem,
    disks: groupDisks(samples.filter((s): s is DiskSample => s !== null)),
    sampledAt: new Date(now()).toISOString(),
    errors: errors.map(maskHome), // tool and fs messages carry absolute paths
  };
  return view;
}
