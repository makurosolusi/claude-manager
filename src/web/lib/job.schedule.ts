import { MIN_EVERY_MIN } from "../../jobs/job.limits.ts";
import { AT_RE, nextDue } from "../../jobs/job.next.ts";
import type { JobSchedule } from "../../jobs/job.types.ts";

// The When section of the job form: presets and a cron subset turned into the schedule the API takes, a plain-English
// summary, and the next run times (the same `nextDue` maths the host uses, so the preview matches what will happen).

export type SchedulePreset = "hourly" | "daily" | "weekdays" | "weekly" | "custom";
export const PRESETS: { id: SchedulePreset; label: string }[] = [
  { id: "hourly", label: "Hourly" }, { id: "daily", label: "Daily" }, { id: "weekdays", label: "Weekdays" }, { id: "weekly", label: "Weekly" }, { id: "custom", label: "Custom cron" },
];
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MON_FRI = [1, 2, 3, 4, 5];
const MAX_EVERY_HOURS = 24;
const MIN_PER_HOUR = 60;

/** What the When section holds, as typed. */
export interface WhenDraft { preset: SchedulePreset; at: string; hours: string; days: number[]; cron: string }
export type ScheduleInput = Omit<JobSchedule, "tz">;
export type ScheduleResult = { schedule: ScheduleInput } | { error: string };

const CRON_SHAPE = "Use minute hour * * weekday, such as 30 9 * * 1-5, or an interval such as */30 * * * *.";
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
  if (f.length !== 5 || !f[0]) return { error: `A cron line has 5 fields (minute hour day month weekday); got ${f[0] ? f.length : 0}. ${CRON_SHAPE}` };
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (dom !== "*" || mon !== "*") return { error: `Day of month and month must be *: jobs run by time and weekday. ${CRON_SHAPE}` };
  const step = /^\*\/(\d{1,4})$/.exec(min);
  if (step && hour === "*" && dow === "*") {
    const every = Number(step[1]);
    return every >= MIN_EVERY_MIN ? { schedule: { every } } : { error: `Runs at most every ${MIN_EVERY_MIN} minutes; */${every} is too often.` };
  }
  const hstep = /^\*\/(\d{1,2})$/.exec(hour);
  if (min === "0" && (hour === "*" || hstep) && dow === "*") {
    const h = hstep ? Number(hstep[1]) : 1;
    return h >= 1 && h <= MAX_EVERY_HOURS ? { schedule: { every: h * MIN_PER_HOUR } } : { error: `The hour step must be 1 to ${MAX_EVERY_HOURS}.` };
  }
  const m = uintIn(min, 0, 59), h = uintIn(hour, 0, 23), days = cronDays(dow);
  if (m === null || h === null) return { error: `Minute must be 0-59 and hour 0-23 (single numbers). ${CRON_SHAPE}` };
  if (days === null) return { error: `Weekday must be *, 0-7 or names such as mon-fri. ${CRON_SHAPE}` };
  const at = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  return { schedule: { at, ...(days.length ? { days } : {}) } };
}

/** The draft as the schedule the API takes, or why it cannot be one. */
export function scheduleOf(d: WhenDraft): ScheduleResult {
  if (d.preset === "custom") return d.cron.trim() ? parseCron(d.cron) : { error: "Write a cron line, such as 0 9 * * 1-5." };
  if (d.preset === "hourly") {
    const h = Number(d.hours);
    return d.hours.trim() && Number.isInteger(h) && h >= 1 && h <= MAX_EVERY_HOURS ? { schedule: { every: h * MIN_PER_HOUR } } : { error: `Every 1 to ${MAX_EVERY_HOURS} hours, in whole hours.` };
  }
  if (!AT_RE.test(d.at)) return { error: "Pick a time, such as 09:00." };
  if (d.preset === "daily") return { schedule: { at: d.at } };
  if (d.preset === "weekdays") return { schedule: { at: d.at, days: MON_FRI } };
  if (!d.days.length) return { error: "Pick at least one day." };
  return { schedule: { at: d.at, ...(d.days.length < 7 ? { days: [...d.days].sort((a, b) => a - b) } : {}) } };
}

/** "every day", "every weekday", "every Monday", "Mon, Wed and Fri". */
function daysWords(days: readonly number[] | undefined): string {
  if (!days?.length || days.length === 7) return "every day";
  if (days.join() === MON_FRI.join()) return "every weekday";
  if (days.join() === "0,6") return "every weekend day";
  if (days.length === 1) return `every ${WEEKDAY_LONG[days[0]!]}`;
  const names = days.map((d) => WEEKDAY_SHORT[d]!);
  return `every ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** "Runs every weekday at 09:00, your time (Asia/Jakarta)" or "Runs every 3 hours, counted from when it starts". */
export function scheduleSummary(s: ScheduleInput, tz: string): string {
  if (s.every !== undefined) {
    const span = s.every % MIN_PER_HOUR === 0 ? (s.every === MIN_PER_HOUR ? "hour" : `${s.every / MIN_PER_HOUR} hours`) : `${s.every} minutes`;
    return `Runs every ${span}, counted from when the job is created.`;
  }
  return `Runs ${daysWords(s.days)} at ${s.at}, your time (${tz}).`;
}

/** The next `n` run times after `from`, as the host will pick them. */
export function nextRuns(s: ScheduleInput, tz: string, from: Date, n = 3): Date[] {
  const out: Date[] = [];
  for (let t = from; out.length < n; ) out.push((t = nextDue({ ...s, tz }, t)));
  return out;
}

/** "Mon 7 Dec, 09:00" in `tz`. */
export function fmtRun(d: Date, tz: string): string {
  // Built from parts: the joining words ("at", ",") differ between ICU versions.
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute}`;
}

/** The browser's zone: the form sends it, so the summary's "your time" is the time the schedule uses. */
export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
