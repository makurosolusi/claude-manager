import { words } from "../../lang/lang.ts";
import { fmtClock, fmtRelative, fmtTime, RELATIVE_MS } from "./format.ts";

const SAY = words({ yesterday: (clock: string) => `Yesterday ${clock}` }, { yesterday: (clock) => `Kemarin ${clock}` });

/** A stamp on one line: "11:22 · 5m ago". */
export const stampText = (s: { when: string; age: string | null }): string => (s.age ? `${s.when} · ${s.age}` : s.when);

/** `when` a message came out ("11:22", "Yesterday 11:22", "Dec 24, 11:22 AM") and its `age`; no age once the date says it all. Null when the time is not known. */
export function stampOf(at: string | null | undefined, now: number): { clock: string; when: string; age: string | null } | null {
  if (!at) return null;
  const t = Date.parse(at);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const clock = fmtClock(d);
  const when = d.toDateString() === today.toDateString() ? clock : d.toDateString() === yesterday.toDateString() ? SAY().yesterday(clock) : fmtTime(at, now);
  return now - t < RELATIVE_MS ? { clock, when, age: fmtRelative(at, now) } : { clock, when: fmtTime(at, now), age: null };
}
