import { cpus, loadavg } from "node:os";
import { workerCap, type MachineLoad } from "../policy/worker.governor.ts";
import { mostRunning } from "../policy/worker.running.ts";
import type { AppsView } from "../server/machine.types.ts";
import { readActivity, type AppActivity } from "./apps.activity.ts";
import { groupApps } from "./apps.group.ts";
import { compressorRatio, parseFront, parseLsappinfoList, parseTopMem } from "./apps.parse.ts";
import { rankApps } from "./apps.score.ts";
import { cpuShare } from "./cpu.share.ts";
import { listPsRows, type RowsResult } from "./process.scan.ts";
import { parseVmStat } from "./system.parse.ts";
import { spawnRunner, type Runner } from "./system.stats.ts";

/** The view is reused for this long; `top` costs about a second of CPU. */
export const APPS_CACHE_MS = 30_000;
/** `top` is given this long (it is slower than the other tools). */
export const TOP_TIMEOUT_MS = 8000;
const NOT_READ = "Couldn't read what apps use. Nothing is suggested.";

/** What `scanApps` can swap out in tests. */
export interface AppsOpts {
  now?: () => number;
  run?: Runner;
  platform?: string;
  rows?: () => Promise<RowsResult>;
  activity?: () => AppActivity | null;
  load?: () => Pick<MachineLoad, "load1" | "cores">;
  cpu?: () => Promise<number | null>;
  running?: () => number;
  selfPids?: readonly number[];
}

let cached: { at: number; view: Promise<AppsView> } | null = null;
/** Drops the 30 s cache (tests only). */
export const resetAppsCache = () => { cached = null; };

/** Per-app memory with idle time and suggestions; cached for 30 s. Never throws: failures give no suggestions and a plain `error`. */
export function scanApps(opts: AppsOpts = {}): Promise<AppsView> {
  const now = opts.now ?? Date.now;
  if (cached && now() - cached.at < APPS_CACHE_MS) return cached.view;
  const view = measure(opts, now()).catch((e: unknown): AppsView => ({ ...empty(now(), true), error: `${NOT_READ} (${e instanceof Error ? e.message : String(e)})` }));
  cached = { at: now(), view };
  return view;
}

const empty = (at: number, supported: boolean): AppsView => ({ supported, apps: [], availableBytes: 0, cap: 1, ratio: 1, activitySince: null, metric: "footprint", scannedAt: new Date(at).toISOString() });

async function measure(o: AppsOpts, at: number): Promise<AppsView> {
  if ((o.platform ?? process.platform) !== "darwin") return empty(at, false);
  const run = o.run ?? spawnRunner;
  const view = empty(at, true);
  const [list, front, top, vm, ps, cpuPct] = await Promise.all([
    run(["lsappinfo", "list"]), run(["lsappinfo", "front"]), run(["top", "-l", "1", "-stats", "pid,mem,cmprs"], TOP_TIMEOUT_MS), run(["vm_stat"]), (o.rows ?? listPsRows)(), (o.cpu ?? cpuShare)(),
  ]);
  const apps = parseLsappinfoList(list);
  const mem = parseTopMem(top);
  const available = parseVmStat(vm);
  // Fail closed: output we cannot read must never lead to a suggestion.
  if (!apps.length || !mem.size || available === null || ps.error || !ps.rows.length) return { ...view, error: ps.error ? `${NOT_READ} (${ps.error})` : NOT_READ };
  const load = { ...(o.load?.() ?? { load1: loadavg()[0] ?? 0, cores: cpus().length || 1 }), availableBytes: available, cpuPct, running: o.running?.() ?? mostRunning(at) };
  const activity = (o.activity ?? readActivity)();
  const ratio = compressorRatio(vm);
  const groups = groupApps(apps, ps.rows, mem);
  const ranked = rankApps(groups, { frontAsn: parseFront(front), selfPids: o.selfPids ?? [process.pid, process.ppid] }, activity, load, ratio, at);
  return {
    ...view, apps: ranked, availableBytes: available, cap: workerCap(load), ratio, metric: groups.some((g) => g.metric === "footprint") ? "footprint" : "rss",
    activitySince: activity ? new Date(activity.since).toISOString() : null,
  };
}
