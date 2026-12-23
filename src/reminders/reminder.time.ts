import { CliError } from "../cli.error.ts";
import { DEFAULT_HOUR, EVENING_HOUR, normal, shortForm, timeWords, type TimeWords } from "./reminder.time.words.ts";
import { NEXT_SESSION } from "./reminder.types.ts";

export const DUE_FORMS = "in 30m | in 2h | in 3d | today [time] | tomorrow [time] | tonight | mon..sun [time] | next mon [time] | next week | 25 dec [time] | HH:MM | YYYY-MM-DD [HH:MM] | next-session (time: 9am, 9:30, 21:00, 9:30pm, noon); the same in Indonesian: besok jam 9 | lusa | nanti malam | senin depan | 2 jam lagi";
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MS = { m: 60_000, h: 3_600_000 } as const;
const UNIT: Record<string, "m" | "h" | "d"> = { m: "m", min: "m", mins: "m", minute: "m", minutes: "m", h: "h", hr: "h", hrs: "h", hour: "h", hours: "h", d: "d", day: "d", days: "d" };
const DOW_RE = /^(sun|mon|tue|wed|thu|fri|sat)(day|sday|nesday|rsday|urday)?$/;
/** Words a quick-add line may put between the task and its time ("call Bob at 5pm"); dropped from the text. */
const LINKS = new Set(["at", "on", "by", "pada"]);
/** Longest time phrase quick add looks for, in words ("the day after tomorrow at 9 in the morning" is 9). */
const PHRASE_MAX_WORDS = 9;
/** Furthest `in N<unit>` reaches; past it the input is a typo, and a huge N would overflow the date. */
export const MAX_AHEAD_DAYS = 3650;
const DAY_MS = 86_400_000;
/** Words that make the phrase after them a time on purpose ("buy a ticket for sat"); only at/on/by are dropped from the text. */
const INTRO = new Set(["at", "on", "by", "for", "before", "until", "pada", "untuk", "sebelum"]);
/** Weekday names that alone may be an ordinary word or name ("Sun cream"). "minggu" is also "week", so alone it is never a day. */
const DAY_NAME = /^(?:sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|rsday|urday)?$|^(?:senin|selasa|rabu|kamis|jumat|sabtu|ahad)$/;
/** "besok atau lusa", "jam 9 sampai jam 10": two times, so none is taken. */
const BETWEEN = new Set(["atau", "or", "sampai", "hingga", "to", "until", "-", "–", "s/d"]);
/** A clock, or a day, left in the text beside the one that was read: the line says more than one time. */
const CLOCK_LEFT = /(?:^| )(?:(?:jam|pukul|pkl) \d|\d{1,2}(?::\d{2})? ?(?:am|pm)(?= |$)|\d{1,2}:\d{2}(?= |$))/i;
const DAY_LEFT = /(?:^| )(?:besok|lusa|tomorrow|tonight|nanti malam|senin|selasa|rabu|kamis|jumat|sabtu|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?= |$)/i;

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
 * MAX_AHEAD_DAYS, is refused. The same times in Indonesian and in everyday words are read too (reminder.time.words.ts); one that
 * could mean two hours ("besok jam 3") is refused. Throws a CliError listing the accepted forms.
 */
export function parseDue(input: string, now: Date = new Date()): string {
  const s = normal(input);
  const words = /^(?:tonight|this evening)$/.test(s) ? null : timeWords(s);
  return parseForm(words ? shortForm(words, now) ?? s : /^sesi (?:depan|berikutnya)$/.test(s) ? NEXT_SESSION : s, now, input);
}

/** Reads `s`, one of the short forms (DUE_FORMS); an error names what was typed (`input`). */
function parseForm(s: string, now: Date, input: string): string {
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

export type RepeatEvery = "hourly" | "daily" | "weekly";
export interface QuickAdd {
  text: string; due: string | null;
  /** The words read as the time, as typed. */
  phrase: string | null;
  /** "tiap senin jam 9": how often, and its first time. `due` is null then, so a caller that cannot repeat never adds it once by accident. */
  repeat?: { every: RepeatEvery; due: string };
}

type Said = TimeWords | "session";
/** What `phrase` says as a time, or null. A weekday alone needs a word before it ("on fri") or a clock after it ("fri 9am"), so "Sun cream" stays text. */
function said(phrase: string, before?: string): Said | null {
  const s = normal(phrase);
  if (s === "minggu" || (DAY_NAME.test(s) && !INTRO.has(before?.toLowerCase() ?? ""))) return null;
  return /^(?:next[ -]session|sesi (?:depan|berikutnya))$/.test(s) ? "session" : timeWords(s);
}
interface Found { phrase: string; said: Said; rest: string[] }
/** The longest time phrase at one end of `words`, leaving at least one word. */
function atEnd(words: readonly string[], end: "tail" | "lead", ok: (s: Said) => boolean = () => true): Found | null {
  for (let k = Math.min(PHRASE_MAX_WORDS, words.length - 1); k >= 1; k--) {
    const rest = end === "tail" ? words.slice(0, -k) : words.slice(k);
    const phrase = (end === "tail" ? words.slice(-k) : words.slice(0, k)).join(" ");
    const s = said(phrase, end === "tail" ? rest.at(-1) : undefined);
    if (s && ok(s)) return { phrase, said: s, rest };
  }
  return null;
}
const hasDay = (s: Said) => s === "session" || !!s.span || !!s.day || !!s.later;
const hasClock = (s: Said) => s === "session" || !!s.span || !!s.clock;
/** The other half of a time said in two places: "besok kirim laporan jam 9". */
const otherHalf = (of: Said) => (s: Said) => s !== "session" && !s.span && hasDay(s) !== hasDay(of) && hasClock(s) !== hasClock(of);
/** The text says another time than the one that was read. */
const saysMore = (text: string, read: { day: boolean; clock: boolean }) => (!read.clock && CLOCK_LEFT.test(text)) || (!read.day && DAY_LEFT.test(text));

/** "tiap senin jam 9", "every day 8am"; null: repeats in a way that is not known here; undefined: "tiap" is an ordinary word ("cek tiap halaman"). */
function repeatOf(words: readonly string[], now: Date): QuickAdd | null | undefined {
  const i = words.findIndex((w) => /^(?:tiap|setiap|every|each)$/i.test(w));
  if (i < 0) return undefined;
  const after = words.slice(i + 1);
  if (/^(?:\d+|bulan|minggu|pekan|tahun|tanggal|tgl|weeks?|months?|years?|other|weekday|weekend)$/i.test(after[0] ?? "")) return null;
  for (let k = Math.min(PHRASE_MAX_WORDS, after.length); k >= 1; k--) {
    const p = normal(after.slice(0, k).join(" "));
    const daily = p.replace(/^(?:hari|day)(?: |$)(?!(?:senin|selasa|rabu|kamis|jumat|sabtu|minggu|ahad)(?: |$))/, "");
    const hourly = p === "jam" || p === "hour";
    const week = timeWords(p)?.day;
    const weekly = week?.kind === "form" && /^[a-z]{3}$/.test(week.form);
    // A day's own times read like tomorrow's; only the clock of that is used.
    if (!hourly && !weekly && daily !== "" && (timeWords(p)?.day || !timeWords(`besok ${daily}`))) continue;
    const rest = [...words.slice(0, i), ...after.slice(k)];
    const phrase = words.slice(i, i + 1 + k).join(" ");
    const clocked = !!timeWords(weekly ? p : `besok ${daily}`)?.clock;
    const onlyClock = (s: Said) => !hasDay(s) && hasClock(s);
    const other = hourly || clocked ? null : atEnd(rest, "tail", onlyClock) ?? atEnd(words.slice(0, i), "tail", onlyClock);
    const clock = other ? ` ${other.phrase}` : "";
    const text = (other ? (other.rest.length < i ? [...other.rest, ...after.slice(k)] : other.rest) : rest).join(" ");
    if (!text || (!other && !clocked && CLOCK_LEFT.test(text))) return null;
    const day = shortForm(timeWords(`besok ${daily}${clock}`) ?? {}, now)?.slice("tomorrow ".length);
    const due = hourly ? tryDue("in 1h", now) : weekly ? tryDue(`${p}${clock}`, now) : day ? tryDue(day, now) : null;
    return !due ? null : { text, due: null, phrase: `${phrase}${clock}`, repeat: { every: hourly ? "hourly" : weekly ? "weekly" : "daily", due } };
  }
  return undefined;
}

/**
 * Splits a quick-add line into the task and its time: the longest time phrase at the end (or, failing that, at the start) is the due,
 * and a linking "at"/"on"/"by" before it is dropped. "call Bob tomorrow 9am" → "call Bob" + tomorrow 09:00. A day at one end and a
 * clock at the other are one time. With no phrase, or one that could mean two times, the whole line is the text and `due` is null.
 */
export function splitQuickAdd(input: string, now: Date = new Date()): QuickAdd {
  const words = input.trim().split(/\s+/).filter(Boolean);
  const none: QuickAdd = { text: words.join(" "), due: null, phrase: null };
  const repeat = repeatOf(words, now);
  if (repeat !== undefined) return repeat ?? none;
  const tail = atEnd(words, "tail");
  const found = tail ?? atEnd(words, "lead");
  if (!found) return none;
  const lead = tail && !(hasDay(tail.said) && hasClock(tail.said)) ? atEnd(tail.rest, "lead", otherHalf(tail.said)) : null;
  const phrase = lead ? `${lead.phrase} ${tail!.phrase}` : found.phrase;
  const rest = [...(lead ?? found).rest];
  const linked = rest.length > 1 ? rest.at(-1)!.toLowerCase() : "";
  if (tail && BETWEEN.has(linked) && (CLOCK_LEFT.test(rest.join(" ")) || DAY_LEFT.test(rest.join(" ")))) return none;
  if (tail && LINKS.has(linked)) rest.pop();
  const text = rest.join(" ");
  const read = [found.said, ...(lead ? [lead.said] : [])];
  const due = saysMore(text, { day: read.some(hasDay), clock: read.some(hasClock) }) ? null : tryDue(phrase, now);
  return due ? { text, due, phrase } : none;
}
