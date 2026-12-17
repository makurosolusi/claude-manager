import { HOUR_MS, SLEEP_AGENT_MAX_HOURS } from "./policy.sleep.constants.ts";

// Whether a `sleep on` call asks for more than a manager may have (`assertAgentSleep`'s limits): every session (--all), no
// end, or an end more than SLEEP_AGENT_MAX_HOURS away. The hook asks about such a call whoever runs it, because a session can
// clear the env that tells the CLI it is an agent (`env -u CLAUDECODE ...`) and then the CLI takes it for the owner.
// Hook fast path: no imports beyond the constants.

const NO_END = /^(?:off|never)$/i;
const DURATION = /^(\d+)([mhd])$/i;
const UNIT_MS = { m: 60_000, h: HOUR_MS, d: 24 * HOUR_MS } as const;
const LIMIT_MS = SLEEP_AGENT_MAX_HOURS * HOUR_MS;

/** The value of `--name v` or `--name=v`, or undefined. */
function flagValue(args: string[], name: string): string | undefined {
  const i = args.findIndex((w) => w === name || w.startsWith(`${name}=`));
  if (i < 0) return undefined;
  return args[i]!.includes("=") ? args[i]!.slice(name.length + 1) : args[i + 1];
}

/** True when the words after `sleep on` are over a manager's limits. A time like 07:00 is under 24 h by nature; an unreadable value is left to the CLI's own 400. */
export function sleepOverLimit(args: string[], now = Date.now()): boolean {
  if (args.includes("--all")) return true;
  const until = flagValue(args, "--until");
  if (until !== undefined) {
    if (NO_END.test(until)) return true;
    const at = /^\d{1,2}:\d{2}$/.test(until) ? NaN : Date.parse(until);
    if (!Number.isNaN(at) && at - now > LIMIT_MS) return true;
  }
  const length = DURATION.exec(flagValue(args, "--for") ?? "");
  return !!length && Number(length[1]) * UNIT_MS[length[2]!.toLowerCase() as keyof typeof UNIT_MS] > LIMIT_MS;
}
