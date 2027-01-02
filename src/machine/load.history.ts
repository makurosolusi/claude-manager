import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { writeWorkersJson } from "../host/workers.unsafe.ts";
import type { LoadPoint, SystemView } from "../server/machine.types.ts";
import { getSystem } from "./system.stats.ts";

// Load over the last day, as the host saw it once a minute. One bucket keeps the worst moment in it; time nobody sampled
// (host down, laptop asleep) has no point.

export const BUCKET_MS = 5 * 60_000;
export const HISTORY_MS = 24 * 3_600_000;

export const historyPath = () => join(appDir(), "machine", "load-history.json");

const num = (v: unknown) => v === null || typeof v === "number";
const isPoint = (p: Partial<LoadPoint> | null): p is LoadPoint => !!p && typeof p.at === "number" && num(p.memUsedPct) && num(p.loadPct) && num(p.diskFreeBytes);
const inWindow = (p: LoadPoint, bucket: number) => p.at > bucket - HISTORY_MS && p.at <= bucket;
const bucketOf = (ms: number) => Math.floor(ms / BUCKET_MS) * BUCKET_MS;

/** The stored points of the last 24 h, oldest first; none when the file is absent or not ours. */
export function readHistory(now: number, path = historyPath()): LoadPoint[] {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as { points?: unknown } | null;
    const points = Array.isArray(v?.points) ? (v.points as (Partial<LoadPoint> | null)[]).filter(isPoint) : [];
    return points.filter((p) => inWindow(p, bucketOf(now))).sort((a, b) => a.at - b.at);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || err instanceof SyntaxError) return [];
    throw new Error(`read load history: ${(err as Error).message}`, { cause: err });
  }
}

const worst = (pick: (a: number, b: number) => number, a: number | null, b: number | null) => (a === null ? b : b === null ? a : pick(a, b));

function reading(sys: SystemView, at: number): LoadPoint {
  const { totalBytes, availableBytes } = sys.mem;
  return {
    at,
    memUsedPct: availableBytes === null || totalBytes <= 0 ? null : Math.round(((totalBytes - availableBytes) / totalBytes) * 100),
    // The real use when it was read; else the load, which only macOS and Linux have (elsewhere it reads as 0).
    loadPct: sys.cpuPct ?? (sys.platform === "other" || sys.cpus <= 0 ? null : Math.round((sys.load[0] / sys.cpus) * 100)),
    diskFreeBytes: sys.disks.find((d) => d.roots.includes("home"))?.freeBytes ?? null,
  };
}

/** Takes one reading and folds it into its 5-minute bucket. */
export async function sampleLoad(now: number, opts: { system?: () => Promise<SystemView>; path?: string } = {}): Promise<void> {
  const path = opts.path ?? historyPath();
  const next = reading(await (opts.system ?? getSystem)(), bucketOf(now));
  const points = readHistory(now, path);
  const old = points.find((p) => p.at === next.at);
  if (old) {
    old.memUsedPct = worst(Math.max, old.memUsedPct, next.memUsedPct);
    old.loadPct = worst(Math.max, old.loadPct, next.loadPct);
    old.diskFreeBytes = worst(Math.min, old.diskFreeBytes, next.diskFreeBytes);
  } else points.push(next);
  writeWorkersJson(path, { points });
}
