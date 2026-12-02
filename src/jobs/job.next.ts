import { CliError } from "../cli.error.ts";
import type { JobSchedule } from "./job.types.ts";

// Pure next-due maths for schedule and loop jobs. Time zones come from Intl (no library); a wall time that does not
// exist (DST gap) lands on the first instant after the gap, one that happens twice on its first occurrence.

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
export const AT_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** True when `tz` is an IANA zone name this runtime knows. */
export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false; // RangeError: unknown zone
  }
}

/** The machine's own zone, the default for a new schedule. */
export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

function wall(t: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

/** Offset of `tz` from UTC at instant `t`, in ms. */
function offsetAt(t: number, tz: string): number {
  const w = wall(t, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(t / 1000) * 1000;
}

/** The instant at which the clock in `tz` reads y-mo-d h:mi (the earlier one when it reads so twice; after the gap when never). */
function wallToUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const before = offsetAt(guess - DAY_MS, tz);
  const after = offsetAt(guess + DAY_MS, tz);
  const valid = [before, after].map((o) => guess - o).filter((c, i) => offsetAt(c, tz) === [before, after][i]);
  return valid.length ? Math.min(...valid) : guess - before;
}

/** The first run time strictly after `from`: `every` minutes later, or the next `at` (HH:MM) on an allowed weekday (0 = Sunday) in `tz`. */
export function nextDue(s: JobSchedule, from: Date): Date {
  if (s.every !== undefined) return new Date(from.getTime() + s.every * MIN_MS);
  const m = AT_RE.exec(s.at ?? "");
  if (!m) throw new CliError(`schedule needs "every" minutes or "at" as HH:MM, got ${JSON.stringify(s.at ?? null)}`);
  const days = s.days?.length ? s.days : [0, 1, 2, 3, 4, 5, 6];
  const today = wall(from.getTime(), s.tz);
  for (let i = 0; i <= 8; i++) {
    const day = new Date(Date.UTC(today.y, today.mo - 1, today.d + i)); // a calendar date; only its UTC fields are read
    if (!days.includes(day.getUTCDay())) continue;
    const t = wallToUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), Number(m[1]), Number(m[2]), s.tz);
    if (t > from.getTime()) return new Date(t);
  }
  throw new CliError(`schedule never fires: days ${JSON.stringify(s.days)} has no weekday 0 to 6`);
}

/** A loop's next run: `gapMin` after the previous run ended. */
export const nextLoopDue = (endedAt: Date, gapMin: number): Date => new Date(endedAt.getTime() + gapMin * MIN_MS);
