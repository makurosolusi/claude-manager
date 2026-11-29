import { beatKey, hasBeat, hookBeat, validBeatId, writeBeat } from "../policy/heartbeat.ts";
import type { HookInput } from "../policy/policy.types.ts";
import { readStdinObject } from "./hook.stdin.ts";

// Worker lifecycle beats (v2.1.0): `subagent-beat` writes the `start` beat, `subagent-stop` the `stop` beat. The host
// tick, the manager's CronCreate rule and the dashboard read them to spot a worker that has gone quiet.

type Env = Record<string, string | undefined>;

const failName = (err: unknown) => (err as NodeJS.ErrnoException).code ?? (err as Error).name;

/**
 * Writes one lifecycle beat for a worker with a valid agent id (a typeless one is stored as "worker"). Claude Code's
 * internal SubagentStop (empty type, never started, spike S6) is told apart from a typeless real worker by its missing
 * beat file: a real worker always has a start or tool beat before it stops, so only that `stop` is skipped.
 */
function lifecycleBeat(ev: "start" | "stop", input: HookInput, env: Env): void {
  const key = beatKey(input, env);
  const id = input.agent_id;
  if (!key || !validBeatId(id)) return;
  if (ev === "stop" && !input.agent_type && !hasBeat(key, id)) return;
  writeBeat(key, id, hookBeat(ev, input, env));
}

/** Hook `subagent-beat` (SubagentStart): the worker's `start` beat. Always 0; a failure is one stderr line. */
export async function runSubagentBeatHook(env: Env = process.env): Promise<number> {
  try {
    // asyncRewake did not wake the main session in spike S1 (2026-11-29, Claude Code 2.1.332); host tick + CronCreate rule + dashboard cover stalls.
    lifecycleBeat("start", await readStdinObject(), env);
  } catch (err) {
    process.stderr.write(`claude-manager hook subagent-beat: failed (${failName(err)}); continuing normally\n`);
  }
  return 0;
}

/** Hook `subagent-stop` (async): the worker's `stop` beat. Always 0; a failure is one stderr line. */
export async function runSubagentStopHook(env: Env = process.env): Promise<number> {
  try {
    lifecycleBeat("stop", await readStdinObject(), env);
  } catch (err) {
    process.stderr.write(`claude-manager hook subagent-stop: failed (${failName(err)}); continuing normally\n`);
  }
  return 0;
}
