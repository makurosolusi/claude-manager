// The calendar of the Gantt (docs/plans/gantt-timeline.md): pixels per moment, the header's date bands, weekends and the
// stretch that is read. Pure. Calendar steps are taken in the owner's time zone, so clock changes stay right.

import { dayStart, monthStart, type Span } from "./journey.timeline.scale.ts";

export type GanttUnit = "hour" | "day" | "week" | "month";
export const PX_PER_DAY = { hour: 1440, day: 96, week: 28, month: 8 };
export const WINDOW_DAYS = { hour: 7, day: 60, week: 180, month: 730 };
export const AHEAD_DAYS = { hour: 0.25, day: 3, week: 14, month: 45 }; // empty room after now

/** One cell of a header row; `from` and `to` may lie outside the view that was asked for. */
export interface Band { from: number; to: number; label: string }

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SATURDAY = 5;

const formats = new Map<string, Intl.DateTimeFormat>();
function format(locale: string, tz: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${tz}|${JSON.stringify(options)}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.DateTimeFormat(locale, { timeZone: tz, ...options })));
  return f;
}

export const xOf = (ms: number, from: number, unit: GanttUnit): number => ((ms - from) / DAY_MS) * PX_PER_DAY[unit];

/** 0 for Monday. */
const weekday = (ms: number, tz: string): number => WEEKDAYS.indexOf(format("en-US", tz, { weekday: "short" }).format(ms));
const weekStart = (ms: number, tz: string): number => dayStart(ms, tz, -weekday(ms, tz));
const yearStart = (ms: number, tz: string): number => monthStart(ms, tz, 1 - Number(format("en-US", tz, { month: "numeric" }).format(ms)));

/** Every period that reaches into the view, from the start of the first one. */
function periods(view: Span, first: number, next: (start: number) => number): Span[] {
  const out: Span[] = [];
  for (let from = first; from < view.to; from = next(from)) out.push({ from, to: next(from) });
  return out;
}

const daysOf = (view: Span, tz: string): Span[] => periods(view, dayStart(view.from, tz), (d) => dayStart(d, tz, 1));

/** Real hours, so a repeated hour shows twice and a skipped one not at all. */
const hoursOf = (view: Span, tz: string): Span[] => daysOf(view, tz).flatMap((day) =>
  periods({ from: day.from, to: Math.min(day.to, view.to) }, day.from, (h) => Math.min(h + HOUR_MS, day.to))
    .filter((h) => h.to > view.from));

/** Header rows, top first: hour = day/hour; day = month/week/day; week = month/week; month = year/month. */
export function bandsOf(view: Span, unit: GanttUnit, tz: string, locale: string): Band[][] {
  const named = (spans: Span[], options: Intl.DateTimeFormatOptions, as = locale): Band[] => {
    const f = format(as, tz, options);
    return spans.map((s) => ({ ...s, label: f.format(s.from) }));
  };
  const months = () => periods(view, monthStart(view.from, tz), (m) => monthStart(m, tz, 1));
  const weeks = (): Band[] => {
    const f = format(locale, tz, { day: "numeric", month: "short" });
    return periods(view, weekStart(view.from, tz), (w) => dayStart(w, tz, 7))
      .map((w) => ({ ...w, label: f.formatRange(w.from, dayStart(w.from, tz, 6)) }));
  };
  if (unit === "hour") {
    return [named(daysOf(view, tz), { weekday: "short", day: "numeric", month: "short" }),
      named(hoursOf(view, tz), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, "en-GB")]; // id-ID would write "14.00"
  }
  if (unit === "month") {
    return [named(periods(view, yearStart(view.from, tz), (y) => monthStart(y, tz, 12)), { year: "numeric" }),
      named(months(), { month: "short" })];
  }
  const rows = [named(months(), { month: "long", year: "numeric" }), weeks()];
  return unit === "day" ? [...rows, named(daysOf(view, tz), { weekday: "short", day: "numeric" })] : rows;
}

/** Saturday 00:00 to Monday 00:00 of every weekend that reaches into the view. */
export function weekendsIn(view: Span, tz: string): Span[] {
  return periods(view, weekStart(view.from, tz), (w) => dayStart(w, tz, 7))
    .map((w) => ({ from: dayStart(w.from, tz, SATURDAY), to: dayStart(w.from, tz, 7) }))
    .filter((w) => w.from < view.to && w.to > view.from);
}

/**
 * The stretch to read: WINDOW_DAYS around `at`, never further ahead than the room after now; `at` null = the one that ends
 * there. Its ends are whole days (hour unit: a whole hour), so it stays the same while time passes.
 */
export function windowOf(unit: GanttUnit, at: number | null, now: number, tz: string): Span {
  const ahead = AHEAD_DAYS[unit];
  const end = unit === "hour" ? Math.ceil((now + ahead * DAY_MS) / HOUR_MS) * HOUR_MS : dayStart(now, tz, ahead + 1);
  const to = at === null ? end : Math.min(end, dayStart(at, tz, Math.ceil(WINDOW_DAYS[unit] / 2) + 1));
  return { from: dayStart(to, tz, -WINDOW_DAYS[unit]), to };
}
