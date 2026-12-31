// How big a request is and the one order of the work (docs/plans/light-first-t2711.md). Pure: the clock is an argument.

export type Size = "light" | "medium" | "hard";

/** Up to here a request is light. */
export const LIGHT_MAX_MIN = 30;
/** Up to here it is medium; above it is hard. */
export const MEDIUM_MAX_MIN = 120;
/** The most minutes a request can be planned at. */
export const MINUTES_MAX = 10_000;
export const MINUTES_HELP = `minutes is required: your own estimate of the whole work, a whole number from 1 to ${MINUTES_MAX} (for example 15)`;

const MIN_MS = 60_000;
/** A pause up to this long between two helpers, or before the first, is the manager's own work; a longer one is waiting. */
const GAP_MS = 10 * MIN_MS;
/** From here a time is said in hours. */
const HOURS_FROM_MIN = 120;

export const isMinutes = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MINUTES_MAX;

/** Time worked: the spans of `runs` joined over short pauses, from `askedAt` on. */
export function workedMs(runs: readonly { startedAt: number; endedAt: number }[], askedAt: number): number {
  let total = 0;
  let end = askedAt;
  for (const r of runs.toSorted((a, b) => a.startedAt - b.startedAt)) {
    const from = r.startedAt - end <= GAP_MS ? end : r.startedAt;
    if (r.endedAt <= from) continue;
    total += r.endedAt - from;
    end = r.endedAt;
  }
  return total;
}

/**
 * The spans one run row worked: until its first end, and since its last resume; the days between are no work. A running one counts
 * until `now`. Spells between those two leave no start behind, so they are left out, and so is the first one of a run resumed before
 * its ends were kept.
 */
export function spansOf(r: { startedAt: number; endedAt: number | null; resumedAt: number | null; firstEnd: number | null }, now: number): { startedAt: number; endedAt: number }[] {
  const endedAt = r.endedAt ?? now;
  if (r.resumedAt === null) return [{ startedAt: r.startedAt, endedAt }];
  if (r.firstEnd === null) return [{ startedAt: r.resumedAt, endedAt }];
  if (r.firstEnd >= r.resumedAt) return [{ startedAt: r.startedAt, endedAt }];
  return [{ startedAt: r.startedAt, endedAt: r.firstEnd }, { startedAt: r.resumedAt, endedAt }];
}

/** The larger of planned and worked decides; without a plan it is at least medium, because nobody knows. */
export function sizeOf(planned: number | null, worked: number): Size {
  const min = Math.max(planned ?? LIGHT_MAX_MIN + 1, worked);
  return min <= LIGHT_MAX_MIN ? "light" : min <= MEDIUM_MAX_MIN ? "medium" : "hard";
}

/** What the order looks at. A step has the size and the urgency of its request. */
export interface Ranked { id: number; material: boolean; urgent: boolean; size: Size; going: boolean; priority: number; at: number }

const RANK: Record<Size, number> = { light: 0, medium: 1, hard: 2 };

/** The one order of the work: urgent, then light before hard, then what is in progress, priority, age. Documents and notes last. */
export const byWork = (a: Ranked, b: Ranked): number =>
  Number(a.material) - Number(b.material) || Number(b.urgent) - Number(a.urgent) || RANK[a.size] - RANK[b.size]
  || Number(b.going) - Number(a.going) || a.priority - b.priority || a.at - b.at || a.id - b.id;

const span = (min: number): string => (min < HOURS_FROM_MIN ? `${min} min` : `${Math.round(min / 60)} h`);

/** "light, ~15 min", "hard, ~45 min planned, 5 h worked"; nothing for a medium one nobody estimated. */
export function sizeWords(r: { size: Size; planned: number | null; worked: number }): string {
  if (r.planned === null) return r.size === "medium" ? "" : `${r.size}, ${span(r.worked)} worked`;
  const tellsWork = r.worked > r.planned || (r.size === "hard" && r.worked > 0);
  return tellsWork ? `${r.size}, ~${span(r.planned)} planned, ${span(r.worked)} worked` : `${r.size}, ~${span(r.planned)}`;
}
