// Time words in Indonesian and everyday English ("besok jam 9", "senin depan", "2 jam lagi", "tomorrow morning"), read by fixed rules and
// said again in the short forms parseDue knows. What can mean two times ("besok jam 3": 03:00 or 15:00) is null: the caller asks.

export const DEFAULT_HOUR = 9;
/** "tonight", "this evening", "nanti malam". */
export const EVENING_HOUR = 18;

/** Hours (24 h) a part of the day covers, and the one it means without a clock. */
const PARTS = {
  morning: { from: 1, to: 11, hour: DEFAULT_HOUR }, noon: { from: 10, to: 15, hour: 12 }, afternoon: { from: 12, to: 18, hour: 15 },
  sore: { from: 14, to: 18, hour: 16 }, evening: { from: 16, to: 23, hour: EVENING_HOUR }, night: { from: 18, to: 23, hour: EVENING_HOUR },
} as const;
type Part = keyof typeof PARTS;
const PART_OF: Record<string, Part> = { pagi: "morning", siang: "noon", sore: "sore", malam: "night", morning: "morning", afternoon: "afternoon", evening: "evening", night: "night", tonight: "night" };
/** Night hours after midnight: "jam 12 malam", "jam 1 malam". Which date they belong to is only clear without a day. */
const AFTER_MIDNIGHT = new Set([12, 1, 2, 3, 4]);

const DOW: Record<string, string> = { senin: "mon", selasa: "tue", rabu: "wed", kamis: "thu", jumat: "fri", sabtu: "sat", minggu: "sun", ahad: "sun" };
const DOW_ID = Object.keys(DOW).join("|");
const DOW_EN = "sun(?:day)?|mon(?:day)?|tue(?:sday|s)?|wed(?:nesday)?|thu(?:rsday|rs|r)?|fri(?:day)?|sat(?:urday)?";
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, agt: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12 };
const MONTH = "jan(?:uari|uary)?|feb(?:ruari|ruary)?|mar(?:et|ch)?|apr(?:il)?|mei|may|jun[ie]?|jul[iy]?|agu(?:stus)?|agt|aug(?:ust)?|sep(?:t|tember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|des(?:ember)?|dec(?:ember)?";
const NUMBER: Record<string, number> = {
  se: 1, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9, sepuluh: 10,
};
const NUM = `\\d+|${Object.keys(NUMBER).join("|")}`;
const HOUR_MIN = 60;
const DAY_MIN = 24 * HOUR_MIN;
const UNITS: [RegExp, number][] = [
  [/^(?:m|mins?|minutes?|menit|mnt)$/, 1], [/^(?:h|hrs?|hours?|jam)$/, HOUR_MIN], [/^(?:d|days?|hari)$/, DAY_MIN], [/^(?:weeks?|minggu|pekan)$/, 7 * DAY_MIN],
];

type Day = { kind: "form"; form: string } | { kind: "ahead"; days: number } | { kind: "date"; day: number; month?: number; year?: number } | { kind: "today" };
interface Clock { h: number; m: number; /** Said as a 24-hour or am/pm time, so it means one hour. */ exact: boolean }
/** What a phrase says: a span from now, or a day, a part of the day and a clock. */
export interface TimeWords { span?: string; day?: Day; part?: Part; clock?: Clock; /** "nanti": later today. */ later?: true }

export const normal = (s: string): string => s.trim().toLowerCase().replace(/jum'at/g, "jumat").replace(/\s+/g, " ").replace(/[,.;!?]+$/, "");
const re = (body: string) => new RegExp(`^(?:${body})(?= |$)`);
const numberOf = (w: string): number => NUMBER[w] ?? Number(w);

/** "2 jam", "setengah jam", "1 hour 30 minutes" as "in 120m"; null when it is no length of time. */
function lengthOf(s: string): string | null {
  if (/^(?:setengah jam|half an hour|half hour)$/.test(s)) return `in ${HOUR_MIN / 2}m`;
  const one = new RegExp(`^(?:(\\d+) ?|(${Object.keys(NUMBER).join("|")}) )([a-z]+)`);
  let rest = s.replace(/^se(?=(?:menit|jam|hari|minggu|pekan)\b)/, "se ");
  let total = 0;
  let last = Infinity;
  while (rest) {
    const m = one.exec(rest);
    const unit = m && UNITS.find(([r]) => r.test(m[3]!))?.[1];
    if (!m || !unit || unit >= last) return null; // only downwards: "1 jam 30 menit"
    total += numberOf(m[1] ?? m[2]!) * unit;
    last = unit;
    rest = rest.slice(m[0].length).replace(/^ (?:and |dan )?/, "");
  }
  // Days keep the wall clock over a DST change, "24 jam" keeps the elapsed time.
  return total === 0 ? null : last >= DAY_MIN ? `in ${total / DAY_MIN}d` : `in ${total}m`;
}

/** "dalam 2 jam", "2 jam lagi", "in 2 weeks": the length needs one of those words, "rapat 2 jam" is how long it takes. */
function spanOf(s: string): string | null {
  const m = /^(in |dalam )?(.+?)( lagi| from now)?$/.exec(s);
  return m && (m[1] || m[3]) ? lengthOf(m[2]!) : null;
}

type Step = [RegExp, (m: RegExpExecArray, out: TimeWords, rest: string) => boolean];
const day = (out: TimeWords, d: Day): boolean => (out.day ? false : ((out.day = d), true));
const part = (out: TimeWords, p: Part): boolean => (out.part ? false : ((out.part = p), true));
const clock = (out: TimeWords, h: number, m: number, exact: boolean): boolean => (out.clock || h > 23 || m > 59 ? false : ((out.clock = { h, m, exact }), true));
const PART_WORD = "pagi|siang|sore|malam|morning|afternoon|evening|night";

/** The pieces of a time phrase, in any order; the first that fits is taken. */
const STEPS: Step[] = [
  [re("hari ini|today"), (m, o) => day(o, m[0] === "today" ? { kind: "form", form: "today" } : { kind: "today" })],
  [re("besok lusa|lusa|(?:the )?day after tomorrow"), (_, o) => day(o, { kind: "ahead", days: 2 })],
  [re("besok|esok|bsk|tomorrow"), (_, o) => day(o, { kind: "form", form: "tomorrow" })],
  [re("tonight"), (_, o) => day(o, { kind: "today" }) && part(o, "night")],
  [re(`(?:nanti|this) (${PART_WORD})`), (m, o) => day(o, { kind: "today" }) && part(o, PART_OF[m[1]!]!)],
  [re("(pagi|siang|sore|malam) ini"), (m, o) => day(o, { kind: "today" }) && part(o, PART_OF[m[1]!]!)],
  [re("(?:minggu|pekan) depan|next week"), (_, o) => day(o, { kind: "form", form: "next week" })],
  [re("minggu ini"), () => false], // this week: no day of it was said
  [re(`(?:hari )?(${DOW_ID})( depan| ini)?`), (m, o) => day(o, { kind: "form", form: `${m[2] === " depan" ? "next " : ""}${DOW[m[1]!]}` })],
  [re(`(next |this )?(${DOW_EN})`), (m, o) => day(o, { kind: "form", form: `${m[1] === "next " ? "next " : ""}${m[2]!.slice(0, 3)}` })],
  [re("(\\d{4}-\\d{2}-\\d{2})"), (m, o) => day(o, { kind: "form", form: m[1]! })],
  [re(`(?:in |dalam )?(${NUM}) (?:hari|days?)(?: lagi| from now)`), (m, o) => day(o, { kind: "ahead", days: numberOf(m[1]!) })],
  [re(`(?:tanggal |tgl )?(\\d{1,2})(?:st|nd|rd|th)? (${MONTH})(?: (\\d{4}))?`), (m, o) => day(o, { kind: "date", day: Number(m[1]), month: MONTHS[m[2]!.slice(0, 3)], ...(m[3] ? { year: Number(m[3]) } : {}) })],
  [re(`(${MONTH}) (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?`), (m, o) => day(o, { kind: "date", day: Number(m[2]), month: MONTHS[m[1]!.slice(0, 3)], ...(m[3] ? { year: Number(m[3]) } : {}) })],
  [re("(?:tanggal|tgl) (\\d{1,2})"), (m, o) => day(o, { kind: "date", day: Number(m[1]) })],
  [re("(?:jam|pukul|pkl) setengah (\\d{1,2})"), (m, o) => Number(m[1]) >= 1 && Number(m[1]) <= 12 && clock(o, Number(m[1]) === 1 ? 12 : Number(m[1]) - 1, 30, false)],
  [re("(?:jam |pukul |pkl |at )?(\\d{1,2})(?:[:.](\\d{2}))? ?(am|pm)"), (m, o) => Number(m[1]) >= 1 && Number(m[1]) <= 12 && clock(o, (Number(m[1]) % 12) + (m[3] === "pm" ? 12 : 0), Number(m[2] ?? 0), true)],
  [re("(?:jam|pukul|pkl) (\\d{1,2})(?:(?:[:.]| lewat )(\\d{1,2}))?"), (m, o) => clock(o, Number(m[1]), Number(m[2] ?? 0), Number(m[1]) > 12 || (m[1]!.length === 2 && m[1]![0] === "0"))],
  [re("(?:jam|pukul|pkl) (\\d{1,2}) kurang (\\d{1,2})"), (m, o) => Number(m[1]) >= 2 && Number(m[2]) >= 1 && clock(o, Number(m[1]) - 1, 60 - Number(m[2]), false)],
  [re("(?:at )?(\\d{1,2}):(\\d{2})"), (m, o) => clock(o, Number(m[1]), Number(m[2]), true)],
  [re("(?:at )?(?:noon)"), (_, o) => clock(o, 12, 0, true)],
  // A bare hour is one only beside the part of the day it is in: "9 in the morning", "8 tonight", "besok 9 pagi". "Hotel 3 malam" is three nights.
  [/^(?:at )?(\d{1,2})(?= (?:(?:in the|at) (?:morning|afternoon|evening|night)|tonight)(?: |$))/, (m, o) => clock(o, Number(m[1]), 0, false)],
  [/^(\d{1,2})(?= (?:pagi|siang|sore|malam)(?: |$))/, (m, o) => !!o.day && clock(o, Number(m[1]), 0, false)],
  [/^at (\d{1,2})(?= |$)/, (m, o) => !!o.part && clock(o, Number(m[1]), 0, false)],
  [re(`(?:in the |at )?(${PART_WORD})`), (m, o) => part(o, PART_OF[m[1]!]!)],
  [re("nanti"), (_, o) => ((o.later = true), true)],
  [re("at|on|pada"), (_, o, rest) => rest !== ""],
];

/** The pieces of `phrase`, or null when a word of it is no time. */
export function timeWords(phrase: string): TimeWords | null {
  let rest = normal(phrase);
  const span = spanOf(rest);
  if (span) return { span };
  const out: TimeWords = {};
  while (rest) {
    const hit = STEPS.map(([r, take]) => ({ m: r.exec(rest), take })).find((x) => x.m);
    if (!hit) return null;
    rest = rest.slice(hit.m![0].length).replace(/^,? /, "");
    if (!hit.take(hit.m!, out, rest)) return null;
  }
  return out.day || out.clock ? out : null;
}

const pad = (n: number) => String(n).padStart(2, "0");
const dateForm = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The one hour `c` can mean, or null. `today`: only an hour still ahead counts. */
function hourOf(c: Clock, w: TimeWords, now: Date): number | null {
  const range = w.part && PARTS[w.part];
  const both = c.exact || c.h > 12 || c.h === 0 ? [c.h] : [c.h, (c.h % 12) + 12].filter((h, i, all) => all.indexOf(h) === i);
  if (range) {
    const fits = both.filter((h) => h >= range.from && h <= range.to);
    if (fits.length === 1) return fits[0]!;
    return w.part === "night" && !w.day && !c.exact && AFTER_MIDNIGHT.has(c.h) ? c.h % 12 : null;
  }
  if (c.exact) return c.h;
  if (w.day?.kind === "today" || (w.later && !w.day)) {
    const ahead = both.filter((h) => h * HOUR_MIN + c.m > now.getHours() * HOUR_MIN + now.getMinutes());
    return ahead.length === 1 || c.h > 6 ? (ahead[0] ?? null) : null;
  }
  return c.h > 6 ? c.h : null; // "jam 3" is 03:00 or 15:00: not said
}

/** The next date with this day number (and month) whose time is still ahead; null for 31 February. */
function dateOf(d: Extract<Day, { kind: "date" }>, h: number, m: number, now: Date): string | null {
  const on = (y: number, mo: number) => { const t = new Date(y, mo - 1, d.day, h, m); return t.getDate() === d.day && d.day > 0 ? t : null; };
  if (d.year !== undefined) { const t = on(d.year, d.month!); return t && dateForm(t); }
  // Eight years reach the next 29 February whatever the century.
  const tries = d.month !== undefined ? Array.from({ length: 9 }, (_, i) => on(now.getFullYear() + i, d.month!)) : Array.from({ length: 13 }, (_, i) => on(now.getFullYear(), now.getMonth() + 1 + i));
  const t = tries.find((x) => x && x > now);
  return t ? dateForm(t) : null;
}

/** The short form of a phrase's words ("next mon 21:00", "2026-12-04 09:00", "in 120m"); null when they mean no one time. */
export function shortForm(w: TimeWords, now: Date): string | null {
  if (w.span) return w.span;
  if (w.day?.kind === "today" && w.part === "night" && !w.clock && now.getHours() < EVENING_HOUR) return "tonight";
  const h = w.clock ? hourOf(w.clock, w, now) : w.part ? PARTS[w.part].hour : DEFAULT_HOUR;
  if (h === null) return null;
  const m = w.clock?.m ?? 0;
  const at = `${pad(h)}:${pad(m)}`;
  const d = w.day ?? (w.later ? { kind: "today" as const } : undefined);
  if (!d) return at;
  if (d.kind === "form") return `${d.form} ${at}`;
  if (d.kind === "date") { const on = dateOf(d, h, m, now); return on && `${on} ${at}`; }
  return `${dateForm(new Date(now.getFullYear(), now.getMonth(), now.getDate() + (d.kind === "ahead" ? d.days : 0)))} ${at}`;
}
