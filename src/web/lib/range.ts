const HOUR_MS = 3_600_000;

/** Time-range choices for the `since` filter, in hours (null = all time). */
export const RANGES = { "24h": 24, "7d": 7 * 24, "30d": 30 * 24, "90d": 90 * 24, all: null } as const;
export type Range = keyof typeof RANGES;
export const DEFAULT_RANGE: Range = "30d";
/** Page-header text for each range. */
export const RANGE_LABEL: Record<Range, string> = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", all: "All time" };

/** Range from a URL param; missing or unknown values fall back to the default. */
export const parseRange = (v: string | null | undefined): Range => (v && Object.hasOwn(RANGES, v) ? (v as Range) : DEFAULT_RANGE);

/** ISO lower bound for a range; "all" maps to the Unix epoch so the server never applies its own default. */
export function sinceFor(range: Range, now = Date.now()): string {
  const hours = RANGES[range];
  return new Date(hours === null ? 0 : now - hours * HOUR_MS).toISOString();
}

/** URL value for a range; the default is omitted so clean URLs stay clean. */
export const rangeParam = (r: Range): Range | undefined => (r === DEFAULT_RANGE ? undefined : r);
