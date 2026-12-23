import type { Rhythm } from "./habits.types.ts";

// When a request is a habit: the same words, at about the same hour, three times in a row (three weeks on one weekday, or three days).
// Pure. Silence is better than a wrong match, so one miss in a row, a different number or a stray hour ends it.

/** One message of the owner. */
export interface Asked { at: number; text: string; project: string; /** His manager made a task of it. */ filed: boolean }
export interface Habit { key: string; rhythm: Rhythm; weekday: number; at: string; project: string; text: string }

export const TIMES_MIN = 3;
/** Two requests are at the same hour when they are at most this far apart. */
export const HOUR_BAND_MIN = 60;
const ALIKE_MIN = 0.75;
const WORDS_MIN = 3;
/** Longer than this is a piece of work of its own, not something he asks again and again. */
const WORDS_MAX = 40;
const DAY_MS = 86_400_000;
const DAY_MIN = 24 * 60;
/** A schedule starts on a quarter hour. */
const STEP_MIN = 15;
/** The last one of a weekly habit is at most this many days ago. */
const WEEKLY_FRESH_DAYS = 8;
/** Going on with the work of the moment, not a request of its own. */
const GOING_ON = /^(ok|oke|okay|ya|yes|sip|siap|lanjut\p{L}*|terus\p{L}*|continue|go on|go ahead|keep going|resume|proceed|coba lagi|try again|ulangi|retry)\b/iu;

export const KEY = "s:";
const words = (text: string): string[] => [...new Set(text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])];
/** A request's words as hashes, sorted: what is kept to know it again after the message itself is gone. A word with a digit is marked. */
export const keyOf = (text: string): string => KEY + words(text).map((w) => (/\p{N}/u.test(w) ? "#" : "") + Bun.hash(w).toString(36)).sort().join(".");

type Marks = ReadonlySet<string>;
const marksOf = (key: string): Marks => new Set(key.slice(KEY.length).split("."));
/** Nearly the same words, and exactly the same numbers: "task 12" is not "task 13". */
function near(x: Marks, y: Marks): boolean {
  let both = 0;
  for (const w of x) if (y.has(w)) both++; else if (w[0] === "#") return false;
  return both / (x.size + y.size - both) >= ALIKE_MIN && ![...y].some((w) => w[0] === "#" && !x.has(w));
}
/** Whether two suggestions are the same one. */
export const alike = (a: string, b: string): boolean => a === b || (a.startsWith(KEY) && b.startsWith(KEY) && near(marksOf(a), marksOf(b)));

/** The calendar day of `t` on this computer's clock, as a running number, and the minute of that day. */
function clockOf(t: number): { day: number; min: number } {
  const d = new Date(t);
  return { day: Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS, min: d.getHours() * 60 + d.getMinutes() };
}
const weekdayOf = (day: number): number => (day + 4) % 7; // day 0 was a Thursday
const weekend = (day: number): boolean => weekdayOf(day) % 6 === 0;

interface Row extends Asked { key: string; marks: Marks; day: number; min: number }

function rowOf(m: Asked): Row | null {
  const key = keyOf(m.text), marks = marksOf(key);
  return marks.size < WORDS_MIN || marks.size > WORDS_MAX || GOING_ON.test(m.text.trim()) ? null : { ...m, key, marks, ...clockOf(m.at) };
}

/** HH:MM of the middle one, on the quarter hour before it. */
function timeOf(rows: readonly Row[]): string {
  const min = rows.map((r) => r.min).sort((a, b) => a - b)[Math.floor(rows.length / 2)]!;
  const at = Math.min(DAY_MIN - STEP_MIN, Math.floor(min / STEP_MIN) * STEP_MIN);
  return [Math.floor(at / 60), at % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

/** The owner's habits, the freshest first. `now` is on this computer's clock too. */
export function habitsIn(asked: readonly Asked[], now: number): Habit[] {
  const byDay = new Map<number, Row[]>();
  const rows = asked.filter((m) => m.at <= now).flatMap((m) => rowOf(m) ?? []).sort((a, b) => b.at - a.at);
  for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
  const today = clockOf(now).day;
  const same = (a: Row, day: number) => byDay.get(day)?.find((r) => r.project === a.project && Math.abs(r.min - a.min) <= HOUR_BAND_MIN && near(r.marks, a.marks));
  /** `a` and the ones before it, as long as `before` finds the next. */
  const chain = (a: Row, before: (day: number) => Row | undefined): Row[] => {
    const out = [a];
    for (let r = before(a.day); r; r = before(r.day)) out.push(r);
    return out;
  };
  const found: Habit[] = [], odd: Marks[] = [];
  for (const a of rows) {
    if (today - a.day > WEEKLY_FRESH_DAYS) break;
    if (odd.some((m) => near(m, a.marks)) || found.some((h) => alike(h.key, a.key))) continue;
    const daily = chain(a, (day) => same(a, day - 1) ?? (weekdayOf(day) === 1 ? same(a, day - 3) : undefined));
    const jumped = daily.some((r, i) => i > 0 && daily[i - 1]!.day - r.day > 1);
    const onWeekend = daily.some((r) => weekend(r.day));
    const row = daily.length >= TIMES_MIN;
    if (row && jumped && onWeekend) { odd.push(a.marks); continue; } // some weekends, not others: no rhythm to offer
    // Still going: the last one was today, yesterday, or on Friday when today is Monday or the weekend.
    const fresh = today - a.day <= 1 || (!onWeekend && weekdayOf(a.day) === 5 && today - a.day <= 3);
    const weekly = chain(a, (day) => same(a, day - 7));
    const run = row ? (fresh ? daily : null) : weekly.length >= TIMES_MIN ? weekly : null;
    if (!run || !run.some((r) => r.filed)) continue;
    found.push({ key: a.key, rhythm: run === weekly ? "weekly" : onWeekend ? "daily" : "weekdays", weekday: weekdayOf(a.day), at: timeOf(run), project: a.project, text: a.text.trim() });
  }
  return found;
}

/** How long one suggestion stands, and the least time between two new ones. */
export const OFFER_MS = 7 * DAY_MS;

/** Every suggestion ever offered (as its key), when the last one was, and whether that one still waits for an answer. */
export interface Offers { keys: string[]; at: number | null; open: boolean }
export const NO_OFFERS: Offers = { keys: [], at: null, open: false };

/** The one suggestion to draw: the current one while it waits and still holds, or a new one when a week has passed. One that was offered never comes back. */
export function pick<S extends { id: string }>(o: Offers, candidates: readonly S[], now: number): S | null {
  if (o.at !== null && now - o.at < OFFER_MS) return (o.open && candidates.find((c) => alike(c.id, o.keys.at(-1)!))) || null;
  return candidates.find((c) => !o.keys.some((k) => alike(k, c.id))) ?? null;
}

/** The offers after the page's word about `id`; null when it is about another suggestion than the current one. */
export function act(o: Offers, id: string, what: "shown" | "close" | "undo", candidates: readonly { id: string }[], now: number): Offers | null {
  const current = o.at !== null && now - o.at < OFFER_MS && o.keys.length > 0 && alike(o.keys.at(-1)!, id);
  if (what === "shown") return current ? o : pick(o, candidates, now)?.id === id ? { keys: [...o.keys, id], at: now, open: true } : null;
  return current ? { ...o, open: what === "undo" } : null;
}
