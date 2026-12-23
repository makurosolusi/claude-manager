// "Will it be enough?": when the account's usage limit runs out at the speed measured in the last hours. Measured readings only
// (Claude Code reports one with a turn); with too few of them, or enough left, there is nothing to say.
import { useEffect, useMemo } from "react";
import type { RateLimitEvent } from "../../host/chat.events.ts";
import { clockAt } from "./workspace.dock.read.ts";

/** One reading of a limit's window; `resetsAt` tells two windows (and two accounts) apart. */
export interface UsageReading { window: string; resetsAt: string; pct: number; at: number }

/** localStorage key of the readings, of all chats: the limit is the account's. */
export const READINGS_KEY = "cm-usage-readings";
const HOUR_MS = 3_600_000;
/** The speed is that of these last hours. */
const LOOK_BACK_MS = 3 * HOUR_MS;
/** Fewer readings, over less time, are no speed. */
const MIN_READINGS = 3;
const MIN_SPAN_MS = 30 * 60_000;
/** An older last reading says nothing about now. */
const FRESH_MS = 30 * 60_000;
/** A few hours of speed do not foretell days: a limit that runs out later than this is not spoken of. */
const AHEAD_MS = 5 * HOUR_MS;

/** The reading of one `rate_limit` event; null when it has no share, no reset or no time of its own. */
export function readingOf(r: (RateLimitEvent & { at?: number }) | null): UsageReading | null {
  return r && r.usedPct !== undefined && r.resetsAt && r.at !== undefined ? { window: r.window, resetsAt: r.resetsAt, pct: r.usedPct, at: r.at } : null;
}

/** `list` with `r`, without what is too old to use. */
export function addReading(list: readonly UsageReading[], r: UsageReading): UsageReading[] {
  const kept = list.filter((x) => x.at > r.at - LOOK_BACK_MS && !(x.at === r.at && x.window === r.window));
  return [...kept, r].sort((a, b) => a.at - b.at);
}

/** When the window of `last` is used up at the measured speed (ms), if that is before it resets; else null. */
export function runsOutAt(list: readonly UsageReading[], last: UsageReading, now: number): number | null {
  if (now - last.at > FRESH_MS || last.pct >= 100) return null;
  const same = list.filter((x) => x.window === last.window && x.resetsAt === last.resetsAt && x.at <= last.at && x.at > last.at - LOOK_BACK_MS);
  const first = same[0];
  if (!first || same.length < MIN_READINGS || last.at - first.at < MIN_SPAN_MS || last.pct <= first.pct) return null;
  const out = last.at + ((100 - last.pct) * (last.at - first.at)) / (last.pct - first.pct);
  return out > now && out < Date.parse(last.resetsAt) && out - now < AHEAD_MS ? out : null;
}

const SPAN: Record<string, string> = { five_hour: "5-hour", seven_day: "weekly" };
/** "At this speed your 5-hour usage limit runs out around 14:20. It resets at 16:00." */
export const runsOutText = (r: UsageReading, out: number): string =>
  `At this speed your ${SPAN[r.window] ?? r.window.replace(/_/g, " ")} usage limit runs out around ${clockAt(out)}. It resets at ${clockAt(Date.parse(r.resetsAt))}.`;

function readAll(): UsageReading[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(READINGS_KEY) ?? "[]");
    return Array.isArray(v) ? (v as UsageReading[]).filter((r) => r && Number.isFinite(r.at) && Number.isFinite(r.pct)) : [];
  } catch { return []; } // blocked storage or a foreign value: nothing is known
}

/** The warning while work runs, else null; every reading this page sees is remembered for it. */
export function useRunsOut(event: RateLimitEvent | null, working: boolean, now: number): string | null {
  const r = readingOf(event);
  const list = useMemo(() => (r ? addReading(readAll(), r) : []), [r?.window, r?.at]);
  useEffect(() => {
    if (!list.length) return;
    try { localStorage.setItem(READINGS_KEY, JSON.stringify(list)); } catch { /* storage blocked: no speed is known, so nothing is said */ }
  }, [list]);
  const out = r && working ? runsOutAt(list, r, now) : null;
  return r && out ? runsOutText(r, out) : null;
}
