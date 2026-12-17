import type { LsApp, TopMem } from "./apps.parse.ts";
import type { PsRow } from "./process.scan.ts";

const MAX_DEPTH = 64;
const KIB = 1024;

/** An app and every process that belongs to it, with the memory the group holds. `metric` is rss when `top` had no figure for any member. */
export interface AppGroup { app: LsApp; rows: PsRow[]; footprintBytes: number; compressedBytes: number; cpu: number; metric: "footprint" | "rss" }

/** The app a process belongs to: its own pid, else an app whose bundle folder holds its executable (the longest folder wins), else the nearest app ancestor. */
function ownerOf(row: PsRow, byPid: Map<number, LsApp>, apps: LsApp[], parents: Map<number, number>): LsApp | undefined {
  const self = byPid.get(row.pid);
  if (self) return self;
  const inBundle = apps.filter((a) => row.command.startsWith(`${a.bundlePath}/`)).sort((a, b) => b.bundlePath.length - a.bundlePath.length)[0];
  if (inBundle) return inBundle;
  let pid = row.ppid;
  for (let depth = 0; depth < MAX_DEPTH && pid > 1; depth++) {
    const app = byPid.get(pid);
    if (app) return app;
    const up = parents.get(pid);
    if (up === undefined) return undefined;
    pid = up;
  }
  return undefined;
}

/**
 * Groups processes under their app. Each process lands in at most one app; processes of no app (Safari's tab processes,
 * daemons) are dropped. Memory is `top`'s footprint per process, or `ps` RSS for a process `top` didn't list.
 */
export function groupApps(apps: LsApp[], rows: PsRow[], mem: Map<number, TopMem>): AppGroup[] {
  const byPid = new Map(apps.map((a) => [a.pid, a]));
  const parents = new Map(rows.map((r) => [r.pid, r.ppid]));
  const groups = new Map<number, AppGroup>();
  for (const row of rows) {
    const app = ownerOf(row, byPid, apps, parents);
    if (!app) continue;
    const g = groups.get(app.pid) ?? { app, rows: [], footprintBytes: 0, compressedBytes: 0, cpu: 0, metric: "rss" as const };
    const m = mem.get(row.pid);
    g.rows.push(row);
    g.footprintBytes += m?.footprintBytes ?? row.rssKb * KIB;
    g.compressedBytes += Math.min(m?.compressedBytes ?? 0, m?.footprintBytes ?? 0);
    g.cpu += row.cpu;
    if (m) g.metric = "footprint";
    groups.set(app.pid, g);
  }
  return [...groups.values()];
}
