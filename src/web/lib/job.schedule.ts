import { MIN_EVERY_MIN } from "../../jobs/job.limits.ts";
import { words } from "../../lang/lang.ts";
import { AT_RE, nextDue } from "../../jobs/job.next.ts";
import type { JobSchedule } from "../../jobs/job.types.ts";

// The When section of the job form: presets and a cron subset turned into the schedule the API takes, a plain-English
// summary, and the next run times (the same `nextDue` maths the host uses, so the preview matches what will happen).

export type SchedulePreset = "hourly" | "daily" | "weekdays" | "weekly" | "custom";
const SAY = words(
  {
    preset: { hourly: "Hourly", daily: "Daily", weekdays: "Weekdays", weekly: "Weekly", custom: "Custom cron" } satisfies Record<SchedulePreset, string>,
    short: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as readonly string[],
    long: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as readonly string[],
    shape: "Use minute hour * * weekday, such as 30 9 * * 1-5, or an interval such as */30 * * * *.",
    fields: (got: number) => `A cron line has 5 fields (minute hour day month weekday); got ${got}.`,
    anyDay: "Day of month and month must be *: jobs run by time and weekday.",
    often: (min: number, every: number) => `Runs at most every ${min} minutes; */${every} is too often.`,
    hourStep: (max: number) => `The hour step must be 1 to ${max}.`,
    numbers: "Minute must be 0-59 and hour 0-23 (single numbers).", weekday: "Weekday must be *, 0-7 or names such as mon-fri.",
    write: "Write a cron line, such as 0 9 * * 1-5.", hours: (max: number) => `Every 1 to ${max} hours, in whole hours.`, time: "Pick a time, such as 09:00.", day: "Pick at least one day.",
    everyDay: "every day", everyWeekday: "every weekday", everyWeekend: "every weekend day", every: (days: string) => `every ${days}`, and: (first: string, last: string) => `${first} and ${last}`,
    span: (min: number) => (min % 60 === 0 ? (min === 60 ? "hour" : `${min / 60} hours`) : `${min} minutes`),
    repeats: (span: string) => `Runs every ${span}, counted from when the job is created.`,
    runs: (days: string, at: string, tz: string) => `Runs ${days} at ${at}, your time (${tz}).`,
    locale: "en-GB",
  },
  {
    preset: { hourly: "Setiap jam", daily: "Harian", weekdays: "Hari kerja", weekly: "Mingguan", custom: "Cron sendiri" },
    short: ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"],
    long: ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"],
    shape: "Pakai menit jam * * hari, misalnya 30 9 * * 1-5, atau selang seperti */30 * * * *.",
    fields: (got) => `Baris cron punya 5 kolom (menit jam tanggal bulan hari); ada ${got}.`,
    anyDay: "Tanggal dan bulan harus *: jadwal berjalan menurut jam dan hari.",
    often: (min, every) => `Paling sering setiap ${min} menit; */${every} terlalu sering.`,
    hourStep: (max) => `Selang jam harus 1 sampai ${max}.`,
    numbers: "Menit harus 0-59 dan jam 0-23 (satu angka saja).", weekday: "Hari harus *, 0-7, atau nama seperti mon-fri.",
    write: "Tulis baris cron, misalnya 0 9 * * 1-5.", hours: (max) => `Setiap 1 sampai ${max} jam, dalam jam bulat.`, time: "Pilih jam, misalnya 09:00.", day: "Pilih minimal satu hari.",
    everyDay: "setiap hari", everyWeekday: "setiap hari kerja", everyWeekend: "setiap akhir pekan", every: (days) => `setiap ${days}`, and: (first, last) => `${first} dan ${last}`,
    span: (min) => (min % 60 === 0 ? (min === 60 ? "jam" : `${min / 60} jam`) : `${min} menit`),
    repeats: (span) => `Berjalan setiap ${span}, dihitung sejak jadwal dibuat.`,
    runs: (days, at, tz) => `Berjalan ${days} pukul ${at}, waktu Anda (${tz}).`,
    locale: "id-ID",
  },
);
export const presets = (): { id: SchedulePreset; label: string }[] => (["hourly", "daily", "weekdays", "weekly", "custom"] as const).map((id) => ({ id, label: SAY().preset[id] }));
export const weekdayShort = (): readonly string[] => SAY().short;
export const MON_FRI = [1, 2, 3, 4, 5];
const MAX_EVERY_HOURS = 24;
const MIN_PER_HOUR = 60;

/** What the When section holds, as typed. */
export interface WhenDraft { preset: SchedulePreset; at: string; hours: string; days: number[]; cron: string }
export type ScheduleInput = Omit<JobSchedule, "tz">;
export type ScheduleResult = { schedule: ScheduleInput } | { error: string };

const DAY_TOKEN: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const uintIn = (s: string, min: number, max: number): number | null => (/^\d{1,2}$/.test(s) && Number(s) >= min && Number(s) <= max ? Number(s) : null);
const dayOf = (s: string): number | null => (s.toLowerCase() in DAY_TOKEN ? DAY_TOKEN[s.toLowerCase()]! : uintIn(s, 0, 7) === null ? null : Number(s) % 7);

/** Cron weekday field ("1-5", "mon,wed", "*") as sorted weekdays; [] means every day; null when it does not parse. */
function cronDays(field: string): number[] | null {
  if (field === "*") return [];
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [a, b, extra] = part.split("-").map(dayOf);
    if (a === null || a === undefined || b === null || extra !== undefined) return null;
    for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (d === (b ?? a)) break; }
  }
  return out.size === 7 ? [] : [...out].sort((x, y) => x - y);
}

/** The cron subset a job can run: a fixed time on some weekdays, or a fixed interval. Anything else gets an error that says why. */
export function parseCron(expr: string): ScheduleResult {
  const f = expr.trim().split(/\s+/);
  const t = SAY();
  if (f.length !== 5 || !f[0]) return { error: `${t.fields(f[0] ? f.length : 0)} ${t.shape}` };
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return { error: `${t.anyDay} ${t.shape}` };
  const step = /^\*\/(\d{1,4})$/.exec(min);
  if (step && hour === "*" && dow === "*") {
    const every = Number(step[1]);
    return every >= MIN_EVERY_MIN ? { schedule: { every } } : { error: t.often(MIN_EVERY_MIN, every) };
  }
  const hstep = /^\*\/(\d{1,2})$/.exec(hour);
  if (min === "0" && (hour === "*" || hstep) && dow === "*") {
    const h = hstep ? Number(hstep[1]) : 1;
    return h >= 1 && h <= MAX_EVERY_HOURS ? { schedule: { every: h * MIN_PER_HOUR } } : { error: t.hourStep(MAX_EVERY_HOURS) };
  }
  const m = uintIn(min, 0, 59), h = uintIn(hour, 0, 23), days = cronDays(dow);
  if (m === null || h === null) return { error: `${t.numbers} ${t.shape}` };
  if (days === null) return { error: `${t.weekday} ${t.shape}` };
  const at = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  return { schedule: { at, ...(days.length ? { days } : {}) } };
}

/** The draft as the schedule the API takes, or why it cannot be one. */
export function scheduleOf(d: WhenDraft): ScheduleResult {
  const t = SAY();
  if (d.preset === "custom") return d.cron.trim() ? parseCron(d.cron) : { error: t.write };
  if (d.preset === "hourly") {
    const h = Number(d.hours);
    return d.hours.trim() && Number.isInteger(h) && h >= 1 && h <= MAX_EVERY_HOURS ? { schedule: { every: h * MIN_PER_HOUR } } : { error: t.hours(MAX_EVERY_HOURS) };
  }
  if (!AT_RE.test(d.at)) return { error: t.time };
  if (d.preset === "daily") return { schedule: { at: d.at } };
  if (d.preset === "weekdays") return { schedule: { at: d.at, days: MON_FRI } };
  if (!d.days.length) return { error: t.day };
  return { schedule: { at: d.at, ...(d.days.length < 7 ? { days: [...d.days].sort((a, b) => a - b) } : {}) } };
}

/** "every day", "every weekday", "every Monday", "Mon, Wed and Fri". */
function daysWords(days: readonly number[] | undefined): string {
  const t = SAY();
  if (!days?.length || days.length === 7) return t.everyDay;
  if (days.join() === MON_FRI.join()) return t.everyWeekday;
  if (days.join() === "0,6") return t.everyWeekend;
  if (days.length === 1) return t.every(t.long[days[0]!]!);
  const names = days.map((d) => t.short[d]!);
  return t.every(t.and(names.slice(0, -1).join(", "), names.at(-1)!));
}

/** "Runs every weekday at 09:00, your time (Asia/Jakarta)" or "Runs every 3 hours, counted from when it starts". */
export function scheduleSummary(s: ScheduleInput, tz: string): string {
  const t = SAY();
  if (s.every !== undefined) return t.repeats(t.span(s.every));
  return t.runs(daysWords(s.days), clock(s.at!), tz);
}

/** A time as read on screen: Indonesian writes "07.00". Inputs and the API keep the colon. */
const clock = (at: string): string => (SAY().locale === "id-ID" ? at.replace(":", ".") : at);

/** The next `n` run times after `from`, as the host will pick them. */
export function nextRuns(s: ScheduleInput, tz: string, from: Date, n = 3): Date[] {
  const out: Date[] = [];
  for (let t = from; out.length < n; ) out.push((t = nextDue({ ...s, tz }, t)));
  return out;
}

/** "Mon 7 Dec, 09:00" in `tz`. */
export function fmtRun(d: Date, tz: string): string {
  // Built from parts: the joining words ("at", ",") differ between ICU versions.
  const p = Object.fromEntries(new Intl.DateTimeFormat(SAY().locale,{ timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month}, ${clock(`${p.hour}:${p.minute}`)}`;
}

/** The browser's zone: the form sends it, so the summary's "your time" is the time the schedule uses. */
export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
