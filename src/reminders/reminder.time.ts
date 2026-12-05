import { CliError } from "../cli.error.ts";
import { NEXT_SESSION } from "./reminder.types.ts";

export const DEFAULT_HOUR = 9;
/** "tonight" / "this evening". */
export const EVENING_HOUR = 18;
export const DUE_FORMS = "in 30m | in 2h | in 3d | today [time] | tomorrow [time] | tonight | mon..sun [time] | next mon [time] | next week | HH:MM | YYYY-MM-DD [HH:MM] | next-session (time: 9am, 9:30, 21:00, 9:30pm, noon)";
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MS = { m: 60_000, h: 3_600_000 } as const;
const UNIT: Record<string, "m" | "h" | "d"> = { m: "m", min: "m", mins: "m", minute: "m", minutes: "m", h: "h", hr: "h", hrs: "h", hour: "h", hours: "h", d: "d", day: "d", days: "d" };
const DOW_RE = /^(sun|mon|tue|wed|thu|fri|sat)(day|sday|nesday|rsday|urday)?$/;
/** Words a quick-add line may put between the task and its time ("call Bob at 5pm"); dropped from the text. */
const LINKS = new Set(["at", "on", "by"]);
/** Longest time phrase quick add looks for, in words ("next mon at 9:30pm" is 4). */
const PHRASE_MAX_WORDS = 5;
/** Furthest `in N<unit>` reaches; past it the input is a typo, and a huge N would overflow the date. */
export const MAX_AHEAD_DAYS = 3650;
const DAY_MS = 86_400_000;
/** Words that make the phrase after them a time on purpose ("buy a ticket for sat"); only at/on/by are dropped from the text. */
const INTRO = new Set(["at", "on", "by", "for", "before", "until"]);
/** First words of a phrase that is a time by itself. */
const TIME_WORDS = new Set(["today", "tomorrow", "tonight", "this", "in", "next", "noon", NEXT_SESSION]);

/** `9am`, `9:30`, `21:00`, `9:30pm`, `noon` to [hour, minute]; null when it is not a time. A bare `9` is not one (ambiguous). */
function parseClock(s: string): [number, number] | null {
  if (s === "noon") return [12, 0];
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(s);
  if (!m || (m[2] === undefined && !m[3])) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === "pm" ? 12 : 0);
  } else if (h > 23) return null;
  return [h, min];
}

// Local wall-clock arithmetic (day offsets through the Date constructor), so a DST change never shifts 09:00 to 08:00 or 10:00.
const at = (base: Date, dayOffset: number, [h, min]: [number, number]) =>
  new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, h, min, 0, 0);
/** The first `clock` at or after `dayOffset` days from now that is still in the future. */
const nextAt = (now: Date, dayOffset: number, clock: [number, number], step: number) => {
  const t = at(now, dayOffset, clock);
  return t <= now ? at(now, dayOffset + step, clock) : t;
};

/**
 * Parses a human due time in the local timezone into an ISO string (or "next-session"); a missing time is 09:00.
 * `HH:MM`, `today [time]`, `tonight` and weekday names mean the next occurrence (a passed time today rolls to tomorrow);
 * `next mon` is the next Monday after today; `next week` is next week's Monday. A date that has passed, or an `in N` past
 * MAX_AHEAD_DAYS, is refused. Throws a CliError listing the accepted forms.
 */
export function parseDue(input: string, now: Date = new Date()): string {
  const s = input.trim().toLowerCase().replace(/\s+/g, " ").replace(/ at (?=\S+$)/, " ");
  const fail = (): never => {
    throw new CliError(`cannot read due time ${JSON.stringify(input.slice(0, 60))}; accepted forms: ${DUE_FORMS}`);
  };
  const dflt: [number, number] = [DEFAULT_HOUR, 0];
  if (s === NEXT_SESSION || s === "next session") return NEXT_SESSION;

  const rel = /^in (\d+) ?([a-z]+)$/.exec(s);
  if (rel && UNIT[rel[2]!]) {
    const n = Number(rel[1]);
    const unit = UNIT[rel[2]!]!;
    if (n * (unit === "d" ? DAY_MS : MS[unit]) > MAX_AHEAD_DAYS * DAY_MS) throw new CliError(`"${input.trim().slice(0, 40)}" is more than ${MAX_AHEAD_DAYS} days ahead; pick a date instead`);
    if (unit === "d") return new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, now.getHours(), now.getMinutes(), now.getSeconds()).toISOString();
    return new Date(now.getTime() + n * MS[unit]).toISOString();
  }

  const date = /^(\d{4})-(\d{2})-(\d{2})(?: (.+))?$/.exec(s);
  if (date) {
    const clock = date[4] === undefined ? dflt : parseClock(date[4]);
    if (!clock) return fail();
    const [y, mo, d] = [Number(date[1]), Number(date[2]), Number(date[3])];
    const t = new Date(y, mo - 1, d, clock[0], clock[1], 0, 0);
    if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return fail(); // e.g. 02-30
    if (t <= now) throw new CliError(`${input.trim().slice(0, 40)} has already passed; pick a time ahead`);
    return t.toISOString();
  }

  if (s === "tonight" || s === "this evening") return nextAt(now, 0, [EVENING_HOUR, 0], 1).toISOString();
  const words = s.split(" ");
  const next = words[0] === "next" && words.length > 1;
  const [word, rest] = next ? [words[1]!, words.slice(2).join(" ")] : [words[0]!, words.slice(1).join(" ")];
  const parsed = rest ? parseClock(rest) : dflt;
  const named = (next && word === "week") || (!next && (word === "today" || word === "tomorrow")) || DOW_RE.test(word);
  if (next && !named) return fail();
  if (named) {
    const clock = parsed ?? fail();
    if (word === "week") return at(now, ((8 - now.getDay()) % 7) || 7, clock).toISOString();
    if (word === "today") return nextAt(now, 0, clock, 1).toISOString(); // like a bare time: a passed one is tomorrow's
    if (word === "tomorrow") return at(now, 1, clock).toISOString();
    const ahead = (DAYS.indexOf(word.slice(0, 3)) - now.getDay() + 7) % 7;
    return (next ? at(now, ahead || 7, clock) : nextAt(now, ahead, clock, 7)).toISOString();
  }

  const bare = parseClock(s);
  if (!bare) return fail();
  return nextAt(now, 0, bare, 1).toISOString();
}

/** The parsed due of `s`, or null when it is not a time. */
const tryDue = (s: string, now: Date): string | null => {
  try {
    return parseDue(s, now);
  } catch {
    return null; // not a time: the caller tries a shorter phrase
  }
};

export interface QuickAdd { text: string; due: string | null; /** The words read as the time, as typed. */ phrase: string | null }

/**
 * True when `phrase` is meant as a time: it starts with a time word ("tomorrow", "in 2h", "next mon"), a clock or a date,
 * or `before` introduces it ("on fri"). A weekday alone needs that word or a clock after it ("fri 9am"), so "Sun cream" stays text.
 */
function introduced(phrase: string, before: string | undefined): boolean {
  const w = phrase.toLowerCase().split(" ");
  if (TIME_WORDS.has(w[0]!) || /^\d/.test(w[0]!)) return true;
  return DOW_RE.test(w[0]!) && (w.length > 1 || (before !== undefined && INTRO.has(before.toLowerCase())));
}

/**
 * Splits a quick-add line into the task and its time: the longest introduced time phrase at the end (or, failing that,
 * at the start) is the due, and a linking "at"/"on"/"by" before it is dropped. "call Bob tomorrow 9am" → "call Bob" +
 * tomorrow 09:00. With no phrase, the whole line is the text and `due` is null.
 */
export function splitQuickAdd(input: string, now: Date = new Date()): QuickAdd {
  const words = input.trim().split(/\s+/).filter(Boolean);
  for (let k = Math.min(PHRASE_MAX_WORDS, words.length - 1); k >= 1; k--) {
    const tail = words.slice(-k).join(" ");
    const head = words.slice(0, -k);
    const due = introduced(tail, head.at(-1)) ? tryDue(tail, now) : null;
    if (!due) continue;
    if (head.length > 1 && LINKS.has(head.at(-1)!.toLowerCase())) head.pop();
    return { text: head.join(" "), due, phrase: tail };
  }
  for (let k = Math.min(PHRASE_MAX_WORDS, words.length - 1); k >= 1; k--) {
    const lead = words.slice(0, k).join(" ");
    const due = introduced(lead, undefined) ? tryDue(lead, now) : null;
    if (due) return { text: words.slice(k).join(" "), due, phrase: lead };
  }
  return { text: words.join(" "), due: null, phrase: null };
}
