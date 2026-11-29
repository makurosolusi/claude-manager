import type { Pressure } from "../server/machine.types.ts";

// Pure parsers for the output of vm_stat, sysctl, /proc and df (`system.stats` spawns and reads them).

const KIB = 1024;
const UNIT_BYTES: Record<string, number> = { K: KIB, M: KIB ** 2, G: KIB ** 3, T: KIB ** 4 };
// Linux PSI `some avg10` percentages from the spec.
const PSI_WARNING = 10;
const PSI_CRITICAL = 40;
// macOS kern.memorystatus_vm_pressure_level values.
const DARWIN_LEVELS: Record<string, Pressure> = { "1": "normal", "2": "warning", "4": "critical" };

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
