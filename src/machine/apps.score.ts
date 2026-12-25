import { workerCap, type MachineLoad } from "../policy/worker.governor.ts";
import type { AppRow } from "../server/machine.types.ts";
import type { AppActivity } from "./apps.activity.ts";
import type { AppGroup } from "./apps.group.ts";
import { protectedReason, type ProtectCtx } from "./apps.protect.ts";
import { IDLE_UNITS, suggestReason } from "./reasons.ts";

const MS_PER_MIN = 60_000;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
/** An app is idle in full after this many minutes unused. */
export const IDLE_FULL_MIN = 120;
/** Nothing is suggested before this many minutes unused. */
export const MIN_IDLE_MIN = 15;
/** Nothing is suggested that would free less than this. */
export const MIN_FREED_BYTES = 300 * MIB;
/** At most this many suggestions at once. */
export const MAX_SUGGESTIONS = 5;
/** CPU use (percent) under which an app counts as quiet, and as fairly quiet; the weights those give the score. */
const QUIET_CPU = 1;
const FAIR_CPU = 5;
const WEIGHT = { quiet: 1, fair: 0.6, busy: 0.2 } as const;

/** Bytes freed by closing the group: the part not compressed counts in full, the compressed part at the compressor's ratio. */
export const freedBytes = (g: AppGroup, ratio: number): number => Math.round(g.footprintBytes - g.compressedBytes + g.compressedBytes / Math.max(1, ratio));

/** How many more workers the machine could carry with `freed` more bytes available (the governor's own cap, before and after). */
export const extraWorkers = (m: MachineLoad, freed: number): number => workerCap({ ...m, availableBytes: m.availableBytes + freed }) - workerCap(m);

const size = (bytes: number) => (bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.round(bytes / MIB)} MB`);
/** "45 min", "3 h", "2 d". */
export const fmtIdle = (min: number): string =>
  min < 60 ? `${Math.round(min)} ${IDLE_UNITS.min}` : min < 2880 ? `${Math.round(min / 60)} ${IDLE_UNITS.hour}` : `${Math.round(min / 1440)} ${IDLE_UNITS.day}`;

/** Minutes the app went unused: since it was last in front, or since sampling began, never longer than the app has run. Null with no sampling yet. */
export function idleMinutes(g: AppGroup, a: AppActivity | null, now: number): number | null {
  if (!a) return null;
  const main = g.rows.find((r) => r.pid === g.app.pid);
  const since = Math.max(a.lastFront[g.app.asn] ?? a.since, main ? now - main.ageSec * 1000 : 0);
  return Math.max(0, (now - since) / MS_PER_MIN);
}

/** Every group as a row; suggestions (best score first, at most five) lead, then the rest by memory. Protected apps and apps with too little to free are never suggested. */
export function rankApps(groups: AppGroup[], ctx: ProtectCtx, a: AppActivity | null, m: MachineLoad, ratio: number, now: number): AppRow[] {
  const rows = groups.map((g): AppRow => {
    const main = g.rows.find((r) => r.pid === g.app.pid);
    const freed = freedBytes(g, ratio);
    const idleMin = idleMinutes(g, a, now);
    const reason = protectedReason(g, ctx);
    let suggest: AppRow["suggest"] = null;
    if (!reason && idleMin !== null && idleMin >= MIN_IDLE_MIN && freed >= MIN_FREED_BYTES) {
      const quiet = g.cpu < QUIET_CPU ? WEIGHT.quiet : g.cpu < FAIR_CPU ? WEIGHT.fair : WEIGHT.busy;
      const score = (freed / GIB) * Math.min(1, idleMin / IDLE_FULL_MIN) * quiet;
      suggest = { score, extraWorkers: extraWorkers(m, freed), why: suggestReason(g.app.name, size(g.footprintBytes), fmtIdle(idleMin)) };
    }
    return {
      asn: g.app.asn, pid: g.app.pid, startedAt: new Date(now - (main?.ageSec ?? 0) * 1000).toISOString(), bundleId: g.app.bundleId ?? "", name: g.app.name,
      memBytes: g.footprintBytes, freedBytes: freed, cpu: Math.round(g.cpu * 10) / 10, procs: g.rows.length, idleMin: idleMin === null ? null : Math.round(idleMin), protected: reason, suggest,
    };
  });
  const top = rows.filter((r) => r.suggest).sort((x, y) => y.suggest!.score - x.suggest!.score).slice(0, MAX_SUGGESTIONS);
  const rest = rows.filter((r) => !top.includes(r)).map((r) => ({ ...r, suggest: null })).sort((x, y) => y.memBytes - x.memBytes);
  return [...top, ...rest];
}
