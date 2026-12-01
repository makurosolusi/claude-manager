import { CliError } from "../cli.error.ts";
import { NEXT_SESSION } from "./reminder.types.ts";

export const DEFAULT_HOUR = 9;
export const DUE_FORMS = "in 30m | in 2h | in 3d | today [time] | tomorrow [time] | mon..sun [time] | HH:MM | YYYY-MM-DD [HH:MM] | next-session (time: 9am, 9:30, 21:00, 9:30pm)";
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MS = { m: 60_000, h: 3_600_000 } as const;

/** `9am`, `9:30`, `21:00`, `9:30pm` to [hour, minute]; null when it is not a time. A bare `9` is not one (ambiguous). */
function parseClock(s: string): [number, number] | null {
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

const at = (base: Date, dayOffset: number, [h, min]: [number, number]) =>
  new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, h, min, 0, 0);

/**
 * Parses a human due time in the local timezone into an ISO string (or "next-session"); a missing time is 09:00.
 * `HH:MM` and weekday names mean the next occurrence. Throws a CliError listing the accepted forms.
 */
export function parseDue(input: string, now: Date = new Date()): string {
  const s = input.trim().toLowerCase().replace(/\s+/g, " ");
  const fail = (): never => {
    throw new CliError(`cannot read due time ${JSON.stringify(input.slice(0, 60))}; accepted forms: ${DUE_FORMS}`);
  };
  const dflt: [number, number] = [DEFAULT_HOUR, 0];
  if (s === NEXT_SESSION || s === "next session") return NEXT_SESSION;

  const rel = /^in (\d+) ?(m|h|d)$/.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    if (rel[2] === "d") return new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, now.getHours(), now.getMinutes(), now.getSeconds()).toISOString();
    return new Date(now.getTime() + n * MS[rel[2] as "m" | "h"]).toISOString();
  }

  const date = /^(\d{4})-(\d{2})-(\d{2})(?: (.+))?$/.exec(s);
  if (date) {
    const clock = date[4] === undefined ? dflt : parseClock(date[4]);
    if (!clock) return fail();
    const [y, mo, d] = [Number(date[1]), Number(date[2]), Number(date[3])];
    const t = new Date(y, mo - 1, d, clock[0], clock[1], 0, 0);
    if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return fail(); // e.g. 02-30
    return t.toISOString();
  }

  const [word, rest] = [s.split(" ")[0]!, s.split(" ").slice(1).join(" ")];
  const clock = rest ? parseClock(rest) : dflt;
  if (word === "today" || word === "tomorrow") {
    if (!clock) return fail();
    return at(now, word === "today" ? 0 : 1, clock).toISOString();
  }
  const dow = DAYS.indexOf(word.slice(0, 3));
  if (dow >= 0 && /^(sun|mon|tue|wed|thu|fri|sat)(day|sday|nesday|rsday|urday)?$/.test(word)) {
    if (!clock) return fail();
    let t = at(now, (dow - now.getDay() + 7) % 7, clock);
    if (t <= now) t = at(now, ((dow - now.getDay() + 7) % 7) + 7, clock);
    return t.toISOString();
  }

  const bare = parseClock(s);
  if (!bare) return fail();
  let t = at(now, 0, bare);
  if (t <= now) t = at(now, 1, bare);
  return t.toISOString();
}
