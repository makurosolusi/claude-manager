import type { Database } from "bun:sqlite";
import { STATS_PROJECTS_MAX, STATS_WINDOWS, SUGGEST_DONE_DAYS, SUGGEST_NEW_DAYS, SUGGEST_SPAM_DAYS } from "./config.ts";
import type { ItemFilter } from "./validate.items.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const [SHORT_DAYS, LONG_DAYS] = STATS_WINDOWS;

/** Items created in the last 7 days (`d7`) and the last 30 (`d30`; it includes the 7). */
export interface StatRow { key: string; d7: number; d30: number }
export interface Stats { windows: readonly number[]; total: { d7: number; d30: number }; byStatus: StatRow[]; byCategory: StatRow[]; byPriority: StatRow[]; byProject: StatRow[] }

/** Breakdown columns (the only text ever put into SQL here); a missing category or priority counts as "none". */
const BREAKDOWNS = { byStatus: "status", byCategory: "COALESCE(category, 'none')", byPriority: "COALESCE(priority, 'none')", byProject: "project" } as const;

/** One grouped query per breakdown over the items created in the longest window, split into the two windows with SUM. */
export function statsOf(db: Database, now = Date.now()): Stats {
  const short = now - SHORT_DAYS * DAY_MS;
  const long = now - LONG_DAYS * DAY_MS;
  const rows = (expr: string, limit: number): StatRow[] =>
    (db.query(`SELECT ${expr} AS key, SUM(created_at >= ?) AS d7, COUNT(*) AS d30 FROM feedback WHERE created_at >= ? GROUP BY key ORDER BY d30 DESC, key LIMIT ?`).all(short, long, limit) as StatRow[]);
  const out = {} as Record<keyof typeof BREAKDOWNS, StatRow[]>;
  for (const [name, expr] of Object.entries(BREAKDOWNS) as [keyof typeof BREAKDOWNS, string][]) out[name] = rows(expr, name === "byProject" ? STATS_PROJECTS_MAX : 100);
  const sum = (k: "d7" | "d30") => out.byStatus.reduce((n, r) => n + r[k], 0);
  return { windows: STATS_WINDOWS, total: { d7: sum("d7"), d30: sum("d30") }, ...out };
}

export interface Suggestion { id: string; label: string; count: number; filter: ItemFilter }

/** Ready-made clean-up filters: the same shape POST /v1/admin/clean takes, so the console can preview and apply them. */
const SUGGESTIONS: readonly { id: string; label: string; status: "spam" | "done" | "new"; days: number }[] = [
  { id: "spam-old", label: `Spam older than ${SUGGEST_SPAM_DAYS} days`, status: "spam", days: SUGGEST_SPAM_DAYS },
  { id: "done-old", label: `Done older than ${SUGGEST_DONE_DAYS} days`, status: "done", days: SUGGEST_DONE_DAYS },
  { id: "new-stale", label: `New and untouched for ${SUGGEST_NEW_DAYS} days`, status: "new", days: SUGGEST_NEW_DAYS },
];

/** The suggestions that match at least one item, with their counts (one query for all of them). */
export function suggestionsOf(db: Database, now = Date.now()): Suggestion[] {
  const sums = SUGGESTIONS.map(() => "COALESCE(SUM(status = ? AND updated_at < ?), 0)").join(", ");
  const args = SUGGESTIONS.flatMap((s) => [s.status, now - s.days * DAY_MS]);
  // `.values()` keeps one cell per column; an object row would merge the identical column names.
  const counts = db.query(`SELECT ${sums} FROM feedback`).values(...args)[0] as number[];
  return SUGGESTIONS.map((s, i) => ({ id: s.id, label: s.label, count: counts[i]!, filter: { status: s.status, olderThanDays: s.days } })).filter((s) => s.count > 0);
}
