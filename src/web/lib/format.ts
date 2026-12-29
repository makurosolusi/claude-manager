import { currentLang, words } from "../../lang/lang.ts";
import { normalizeModel } from "./model.tier.ts";

// Every number, amount, time and age of the page, in the language in use (src/lang/lang.ts). In the host that is always English.

const compact = new Intl.NumberFormat("en-US", { notation: "compact", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const usdWhole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdCompact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });
const integer = new Intl.NumberFormat("en-US");
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdSmall = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 2 });

const pct = new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });

const datesOf = (locale: string) => ({
  monthDay: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
  monthDayYear: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" }),
});
const DATES = { en: datesOf("en-US"), id: datesOf("id-ID") };

/** One clock for both languages, 24 hours with a colon: Indonesian's own locale would write "14.30", so it is always en-GB. */
const clockFormat = (second?: "2-digit") => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second, hourCycle: "h23" });
const CLOCK = clockFormat();
const CLOCK_SECONDS = clockFormat("2-digit");

/** An English number as the language in use writes it: "$1,234.50" is "$1.234,50" in Indonesian. K, M and B stay, as an Indonesian "M" means a thousand million. */
const num = (en: string): string => (currentLang() === "id" ? en.replace(/[.,]/g, (c) => (c === "." ? "," : ".")) : en);

const AGE = words(
  { now: "just now", mins: (n: number) => `${n}m ago`, hours: (n: number) => `${n}h ago`, days: (n: number) => `${n}d ago` },
  { now: "baru saja", mins: (n) => `${n} mnt lalu`, hours: (n) => `${n} jam lalu`, days: (n) => `${n} hari lalu` },
);
const SPAN = words(
  { secs: (n: number) => `${n}s`, mins: (n: number) => `${n}m`, hours: (n: number) => `${n}h`, days: (n: number) => `${n}d` },
  { secs: (n) => `${n} dtk`, mins: (n) => `${n} mnt`, hours: (n) => `${n} jam`, days: (n) => `${n} hari` },
);

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Below this age a timestamp reads "just now". */
const JUST_NOW_MS = 45 * SEC;
/** Up to this age a timestamp is shown in days ("3d ago"); older ones get a date. */
const RELATIVE_DAYS_MAX = 7;
/** The same limit as an age. */
export const RELATIVE_MS = RELATIVE_DAYS_MAX * DAY;

/** Intl throws on an invalid Date; a bad time must never take a card down. */
const clockOr = (f: Intl.DateTimeFormat, d: Date): string => (Number.isNaN(d.getTime()) ? "—" : f.format(d));
/** The clock time alone: "23:05", "—" when invalid. */
export const fmtClock = (d: Date): string => clockOr(CLOCK, d);
/** The clock time with seconds: "23:05:59", "—" when invalid. */
export const fmtClockSeconds = (d: Date): string => clockOr(CLOCK_SECONDS, d);

/** Counts from this size up use the compact form. */
const COMPACT_MIN = 1000;

/** Token counts: integers below 1K, otherwise compact with one decimal ("2.0B", "1.3B") so a column never jitters. */
export const fmtTokens = (n: number) => num(Math.abs(n) < COMPACT_MIN ? integer.format(n) : compact.format(n));

/** Plain integer with thousands separators. */
export const fmtInt = (n: number) => num(integer.format(n));

/** A number with `digits` decimals and no thousands separators: "1.5", "1,5" in Indonesian. */
export const fmtFixed = (n: number, digits = 1) => num(n.toFixed(digits));

const isSubCent = (n: number): boolean => n > 0 && n < 0.01;
/** USD amount; a sub-cent one reads "<$0.01" instead of a false $0.00 or a long row of zeros. */
export const fmtUsd = (n: number) => num(isSubCent(n) ? "<$0.01" : usd.format(n));
/** Like `fmtUsd`, but a sub-cent amount keeps 2 significant digits: for tooltips and unit prices. */
export const fmtUsdExact = (n: number) => num(isSubCent(n) ? usdSmall.format(n) : usd.format(n));

/** Chart-axis USD: whole dollars from $1 ("$800"), compact from $1K ("$1.2K"), sub-dollar values keep cents. */
export function fmtUsdAxis(n: number): string {
  if (n >= COMPACT_MIN) return num(usdCompact.format(n));
  return num(n >= 1 || n === 0 ? usdWhole.format(n) : usd.format(n));
}

/** "Nov 3", "Nov 3, 2025" when that is not the year of `now`; "3 Nov" in Indonesian. */
const dateOf = (d: Date, now: number): string => {
  const { monthDay, monthDayYear } = DATES[currentLang()];
  return d.getFullYear() === new Date(now).getFullYear() ? monthDay.format(d) : monthDayYear.format(d);
};

/** A "yyyy-mm-dd" text as that local day; null for any other text. */
const localDay = (day: string): Date | null => {
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) ?? [];
  const date = new Date(Number(y), Number(m) - 1, Number(d));
  // A day past its month's end rolls over into the next one, so the parts are compared.
  return date.getMonth() === Number(m) - 1 && date.getDate() === Number(d) ? date : null;
};

/** A "yyyy-mm-dd" day as a date of the app, read as a local day; any other text comes back unchanged. */
export function fmtDay(day: string, now: number = Date.now()): string {
  const date = localDay(day);
  return date ? dateOf(date, now) : day;
}

/** Like `fmtDay`, but always with the year: for a date whose age matters. */
export function fmtDayYear(day: string): string {
  const date = localDay(day);
  return date ? DATES[currentLang()].monthDayYear.format(date) : day;
}

/** Local date-time for an ISO timestamp or epoch ms ("Nov 27, 23:05", in Indonesian "27 Nov, 23:05"; year only when not the current one), "—" when missing or invalid. */
export function fmtTime(at: string | number | null | undefined, now: number = Date.now()): string {
  if (!at) return "—";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "—";
  return `${dateOf(d, now)}, ${fmtClock(d)}`;
}

/** Age of an ISO timestamp relative to `now`: "just now", "12m ago", "5h ago", "3d ago", "Nov 3", "Nov 3, 2025"; "5 mnt lalu" in Indonesian. */
export function fmtRelative(iso: string | null | undefined, now: number): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const age = now - t; // negative (clock skew, future ts) reads as "just now"
  const say = AGE();
  if (age < JUST_NOW_MS) return say.now;
  if (age < HOUR) return say.mins(Math.max(1, Math.floor(age / MIN)));
  if (age < DAY) return say.hours(Math.floor(age / HOUR));
  if (age < RELATIVE_DAYS_MAX * DAY) return say.days(Math.floor(age / DAY));
  return dateOf(new Date(t), now);
}

/** Short elapsed duration: 3000 → "3s", 125000 → "2m", 7200000 → "2h", 3 days → "3d" ("3 dtk", "2 mnt", "2 jam", "3 hari"); negatives clamp to "0s". */
export function fmtDuration(ms: number): string {
  const t = Math.max(0, ms);
  const say = SPAN();
  if (t < MIN) return say.secs(Math.floor(t / SEC));
  if (t < HOUR) return say.mins(Math.floor(t / MIN));
  if (t < DAY) return say.hours(Math.floor(t / HOUR));
  return say.days(Math.floor(t / DAY));
}

/** Last two path segments of a project cwd ("/Users/me/acme/web" → "acme/web"), "—" when missing. */
export function fmtProject(cwd: string | null | undefined): string {
  if (!cwd) return "—";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts.slice(-2).join("/") : cwd;
}

/** Short model name without vendor prefix or date: "claude-opus-4-7-20260101" → "opus-4-7". */
export const fmtModel = (id: string | null | undefined) => (id ? normalizeModel(id).replace(/^claude-/, "") : "—");

/** "1 request" / "3 requests": `n` formatted with `fmtInt`, noun pluralised with a plain "s" unless `many` is given ("dispatches"). For English words only: in a word table's Indonesian side write `${fmtInt(n)} tugas`. */
export const plural = (n: number, noun: string, many = `${noun}s`) => `${fmtInt(n)} ${n === 1 ? noun : many}`;

/** Positive shares below this read "<0.1%" instead of a false "0.0%". */
const PCT_FLOOR = 0.001;

/** A 0..1 ratio as a percentage with one decimal: 0.912 → "91.2%"; tiny non-zero ratios → "<0.1%". */
export const fmtPct = (ratio: number) => num(ratio > 0 && ratio < PCT_FLOOR ? "<0.1%" : pct.format(ratio));

/** Signed percent change for display: 0 decimals from 10% up ("24%"), 1 below ("3.4%"). */
export const fmtDeltaPct = (v: number) => num(`${Math.abs(v) >= DELTA_WHOLE_PCT ? Math.abs(v).toFixed(0) : Math.abs(v).toFixed(1)}%`);
const DELTA_WHOLE_PCT = 10;

/** Percent change from `prev` to `cur`; null when there is no usable baseline (missing or zero). */
export function fmtDelta(cur: number, prev: number | null | undefined): number | null {
  if (prev == null || prev === 0) return null;
  return ((cur - prev) / prev) * 100;
}

/** Share of prompt tokens served from cache: cache_read / (input + cache_read + cache_write); 0 when no prompt tokens. */
export function cacheHitRate(u: { input: number; cache_read: number; cache_write: number }): number {
  const prompt = u.input + u.cache_read + u.cache_write;
  return prompt > 0 ? u.cache_read / prompt : 0;
}

