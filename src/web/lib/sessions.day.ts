import { currentLang, words } from "../../lang/lang.ts";
import type { SessionRow } from "../../server/dashboard.types.ts";
import { fmtDuration } from "./format.ts";

const formats = (locale: string) => ({
  weekdayMonthDay: new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric" }),
  monthDay: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
  weekdayMonthDayYear: new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
});
const DATES = { en: formats("en-US"), id: formats("id-ID") };

const SAY = words(
  { today: "Today", yesterday: "Yesterday", none: "None", noActivity: "No activity", under: "<1m" },
  { today: "Hari ini", yesterday: "Kemarin", none: "Kosong", noActivity: "Tidak ada kegiatan", under: "<1 mnt" },
);

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
/** Day key of a session without a usable `last_ts`. */
export const NO_DAY = "none";

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Local calendar day of an ISO timestamp as "YYYY-MM-DD"; `NO_DAY` when missing or invalid. */
export function dayKey(iso: string | null | undefined): string {
  const d = new Date(iso ?? NaN);
  return Number.isNaN(d.getTime()) ? NO_DAY : keyOf(d);
}

/** Header label of a local day: "Today", "Yesterday", else "Fri, Nov 21" (year only when it is not the current one); `short` drops the weekday and shortens the year ("Nov 21", "Nov 21 '25") for phones. */
export function dayLabel(key: string, now: number, short = false): string {
  const t = SAY();
  if (key === NO_DAY) return short ? t.none : t.noActivity;
  const today = new Date(now);
  if (key === keyOf(today)) return t.today;
  // Calendar arithmetic (not -24h) so a DST shift never skips or repeats a day.
  if (key === keyOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) return t.yesterday;
  const { weekdayMonthDay, monthDay, weekdayMonthDayYear } = DATES[currentLang()];
  const [y, m, d] = key.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  const thisYear = y === today.getFullYear();
  if (short) return monthDay.format(date) + (thisYear ? "" : ` '${String(y).slice(-2)}`);
  return (thisYear ? weekdayMonthDay : weekdayMonthDayYear).format(date);
}

/** "2h 14m" between first and last activity ("<1m", "14m", "1d 3h"); "—" when either end is missing or invalid. */
export function fmtSpan(first: string | null | undefined, last: string | null | undefined): string {
  const a = Date.parse(first ?? "");
  const b = Date.parse(last ?? "");
  if (Number.isNaN(a) || Number.isNaN(b)) return "—";
  const ms = Math.max(0, b - a);
  if (ms < MIN) return SAY().under;
  const mins = Math.floor(ms / MIN) % MINUTES_PER_HOUR;
  const hours = Math.floor(ms / HOUR) % HOURS_PER_DAY;
  const days = Math.floor(ms / DAY);
  // One unit of fmtDuration each, so the units read the same as everywhere else.
  const two = (big: number, small: number) => (small ? `${fmtDuration(big)} ${fmtDuration(small)}` : fmtDuration(big));
  if (days) return two(days * DAY, hours * HOUR);
  if (hours) return two(hours * HOUR, mins * MIN);
  return fmtDuration(mins * MIN);
}

/** `short`: the phone label (see dayLabel). */
export interface DayGroup<T> { key: string; label: string; short: string; rows: T[]; cost: number; unpriced: number }

/** Groups rows (already newest-first) into runs of the same local `last_ts` day; keeps input order, sums cost per day. */
export function groupByDay<T extends Pick<SessionRow, "last_ts" | "cost_usd" | "unpriced">>(rows: T[], now: number): DayGroup<T>[] {
  const out: DayGroup<T>[] = [];
  const byKey = new Map<string, DayGroup<T>>();
  for (const r of rows) {
    const key = dayKey(r.last_ts);
    let g = byKey.get(key);
    if (!g) {
      g = { key, label: dayLabel(key, now), short: dayLabel(key, now, true), rows: [], cost: 0, unpriced: 0 };
      byKey.set(key, g);
      out.push(g);
    }
    g.rows.push(r);
    g.cost += r.cost_usd;
    g.unpriced += r.unpriced;
  }
  return out;
}
