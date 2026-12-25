import { words } from "../../lang/lang.ts";

const HOUR_MS = 3_600_000;

/** Time-range choices for the `since` filter, in hours (null = all time). */
export const RANGES = { "24h": 24, "7d": 7 * 24, "30d": 30 * 24, "90d": 90 * 24, all: null } as const;
export type Range = keyof typeof RANGES;
export const DEFAULT_RANGE: Range = "30d";
const SAY = words(
  { h24: "Last 24 hours", d7: "Last 7 days", d30: "Last 30 days", d90: "Last 90 days", all: "All time", p24: "24 hours", p7: "7 days", p30: "30 days", p90: "90 days", pAll: "all time" },
  { h24: "24 jam terakhir", d7: "7 hari terakhir", d30: "30 hari terakhir", d90: "90 hari terakhir", all: "Sepanjang waktu", p24: "24 jam", p7: "7 hari", p30: "30 hari", p90: "90 hari", pAll: "sepanjang waktu" },
);
/** Page-header text for each range. */
export const RANGE_LABEL: Record<Range, string> = {
  get "24h"() { return SAY().h24; }, get "7d"() { return SAY().d7; }, get "30d"() { return SAY().d30; }, get "90d"() { return SAY().d90; }, get all() { return SAY().all; },
};
/** The length of a range on its own, for "vs prev. 30 days". */
export const periodLabel = (r: Range): string => ({ "24h": SAY().p24, "7d": SAY().p7, "30d": SAY().p30, "90d": SAY().p90, all: SAY().pAll })[r];

/** Range from a URL param; missing or unknown values fall back to the default. */
export const parseRange = (v: string | null | undefined): Range => (v && Object.hasOwn(RANGES, v) ? (v as Range) : DEFAULT_RANGE);

/** ISO lower bound for a range; "all" maps to the Unix epoch so the server never applies its own default. */
export function sinceFor(range: Range, now = Date.now()): string {
  const hours = RANGES[range];
  return new Date(hours === null ? 0 : now - hours * HOUR_MS).toISOString();
}

/** URL value for a range; the default is omitted so clean URLs stay clean. */
export const rangeParam = (r: Range): Range | undefined => (r === DEFAULT_RANGE ? undefined : r);
