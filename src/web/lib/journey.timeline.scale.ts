// The time axis of the project timeline: which stretch is shown, where a moment sits on it, and its ticks. Pure.
// Days are calendar days in the owner's time zone, so a day is 23 or 25 hours long when the clock changes.

export const SCALES = ["day", "week", "month"] as const;
export type TimelineScale = (typeof SCALES)[number];

/** What is asked for: a scale and a moment inside it; `at` null = the stretch that ends today. */
export interface JourneyRange { scale: TimelineScale; at: number | null }
/** The stretch itself: from the first midnight up to (not including) the last one. */
export interface Span { from: number; to: number }

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
const DAY_TICK_HOURS = 3;
const MONTH_TICK_DAYS = 7;

interface Wall { y: number; m: number; d: number; h: number; min: number; s: number }

const formats = new Map<string, Intl.DateTimeFormat>();
/** What the clock on the wall says in `tz` at a moment. */
function wall(ms: number, tz: string): Wall {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formats.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour!, min: p.minute!, s: p.second! };
}

const offset = (ms: number, tz: string): number => {
  const w = wall(ms, tz);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.min, w.s) - Math.floor(ms / 1000) * 1000;
};

/**
 * The first moment the wall clock in `tz` shows this; days and months past their end roll over. A time the clock skips (some zones
 * jump at midnight) is the moment of the jump.
 */
function atWall(y: number, m: number, d: number, h: number, tz: string): number {
  const utc = Date.UTC(y, m - 1, d, h);
  // The offsets a day before and after are the two sides of any clock change near this time.
  const tries = [-DAY_MS, DAY_MS].map((by) => utc - offset(utc + by, tz));
  const shown = tries.filter((t) => t + offset(t, tz) === utc);
  return shown.length ? Math.min(...shown) : Math.max(...tries);
}

/** Midnight of the day `days` after the day of `ms`. */
export function dayStart(ms: number, tz: string, days = 0): number {
  const w = wall(ms, tz);
  return atWall(w.y, w.m, w.d + days, 0, tz);
}

/** Midnight of the first day of the month `months` after the month of `ms`. */
export const monthStart = (ms: number, tz: string, months = 0): number => {
  const w = wall(ms, tz);
  return atWall(w.y, w.m + months, 1, 0, tz);
};

/** Day: that day. Week: the 7 days that end with it. Month: its calendar month. */
export function spanOf({ scale, at }: JourneyRange, now: number, tz: string): Span {
  const t = at ?? now;
  if (scale === "month") return { from: monthStart(t, tz), to: monthStart(t, tz, 1) };
  return { from: dayStart(t, tz, scale === "week" ? 1 - WEEK_DAYS : 0), to: dayStart(t, tz, 1) };
}

export const includesNow = (s: Span, now: number): boolean => s.from <= now && now < s.to;

/** One stretch back (-1) or forward (1). Landing on the stretch with today in it gives `at` null again. */
export function step(range: JourneyRange, by: -1 | 1, now: number, tz: string): JourneyRange {
  const t = range.at ?? now;
  const at = range.scale === "month" ? monthStart(t, tz, by) : dayStart(t, tz, by * (range.scale === "week" ? WEEK_DAYS : 1));
  const next = { scale: range.scale, at };
  const today = dayStart(now, tz);
  const holdsToday = includesNow(spanOf(next, now, tz), now) && (range.scale === "month" || dayStart(at, tz) === today);
  return holdsToday ? { scale: range.scale, at: null } : next;
}

/** Where a moment sits in the span, 0 to 100; outside it, the nearer edge. */
export const percent = (ms: number, s: Span): number => Math.min(100, Math.max(0, ((ms - s.from) / (s.to - s.from)) * 100));

/** Midnight of every day in the span, oldest first. */
export function daysIn(s: Span, tz: string): number[] {
  const days: number[] = [];
  for (let d = s.from; d < s.to; d = dayStart(d, tz, 1)) days.push(d);
  return days;
}

export interface Tick { at: number; label: string }

/** Day: every 3 hours. Week: every day. Month: every 7th day. */
export function ticks(scale: TimelineScale, s: Span, tz: string, locale: string): Tick[] {
  if (scale === "day") {
    const w = wall(s.from, tz);
    return Array.from({ length: 24 / DAY_TICK_HOURS }, (_, i) => {
      const h = i * DAY_TICK_HOURS;
      return { at: atWall(w.y, w.m, w.d, h, tz), label: `${String(h).padStart(2, "0")}:00` };
    });
  }
  const f = new Intl.DateTimeFormat(locale, { timeZone: tz, day: "numeric", ...(scale === "week" ? { weekday: "short" } : { month: "short" }) });
  return daysIn(s, tz).filter((_, i) => scale === "week" || i % MONTH_TICK_DAYS === 0).map((at) => ({ at, label: f.format(at) }));
}
