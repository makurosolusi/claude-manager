import { parseArgs } from "node:util";
import { HOUR_MS, SLEEP_AGENT_MAX_HOURS } from "./policy.sleep.constants.ts";

// Whether a `sleep on` call asks for more than a manager may have (`assertAgentSleep`'s limits): every session (--all), no
// end, or an end more than SLEEP_AGENT_MAX_HOURS away. The hook asks about such a call whoever runs it, because a session can
// clear the env that tells the CLI it is an agent (`env -u CLAUDECODE ...`) and then the CLI takes it for the owner.
// The words are read the way the CLI reads them (`parseArgs`: the last repeat of a flag wins; a value is trimmed), and
// anything that does not parse cleanly counts as over the limit, so a spelling the two read differently is asked about.
// Hook fast path: node's own `util` and the constants only.

const NO_END = /^(?:off|never)$/i;
const DURATION = /^(\d+)([mhd])$/i;
const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const UNIT_MS = { m: 60_000, h: HOUR_MS, d: 24 * HOUR_MS } as const;
const LIMIT_MS = SLEEP_AGENT_MAX_HOURS * HOUR_MS;

/** True when one flag value is within a manager's limit; false for no end, too far, or anything unreadable. */
function within(value: unknown, readOf: (text: string) => boolean): boolean {
  return typeof value === "string" && readOf(value.trim());
}

/** True when the words after `sleep on` are over a manager's limits (or cannot be read as within them). */
export function sleepOverLimit(args: string[], now = Date.now()): boolean {
  if (args.some((w) => w === "--all" || w.startsWith("--all="))) return true;
  let values: { until?: unknown; for?: unknown };
  try {
    values = parseArgs({ args, options: { until: { type: "string" }, for: { type: "string" } }, strict: false, allowPositionals: true }).values;
  } catch {
    return true; // the CLI's parser would refuse it too; asking is harmless
  }
  if (values.until !== undefined && !within(values.until, (t) => CLOCK.test(t) || (!NO_END.test(t) && Date.parse(t) - now <= LIMIT_MS && !Number.isNaN(Date.parse(t))))) return true;
  const length = (t: string) => {
    const m = DURATION.exec(t);
    return !!m && Number(m[1]) * UNIT_MS[m[2]!.toLowerCase() as keyof typeof UNIT_MS] <= LIMIT_MS;
  };
  return values.for !== undefined && !within(values.for, length);
}
