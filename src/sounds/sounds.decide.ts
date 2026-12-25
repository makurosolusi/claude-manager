import { beatKey, readBeats, workerHealth } from "../policy/heartbeat.ts";
import type { HookInput } from "../policy/policy.types.ts";
import type { SoundEvent } from "./sounds.types.ts";

type Env = Record<string, string | undefined>;
/** What Claude Code sends to Notification and Stop; `notification_type` is on Notification only, `last_assistant_message` on Stop. */
export type SoundHookInput = HookInput & { notification_type?: unknown; last_assistant_message?: unknown };

/** True while a worker of this session still runs: working, or waiting on a foreground shell. A stalled one (quiet past its wait) does not hold the sound back. */
function workersRunning(input: HookInput, env: Env, now: number): boolean {
  const key = beatKey(input, env);
  if (!key) throw new Error("no valid session id");
  return [...readBeats(key).values()].some((b) => {
    const { state } = workerHealth(b, now);
    return state === "working" || state === "waiting-shell";
  });
}

/**
 * The sound event one hook call stands for, or null for none. `confirm`: a Notification for a permission prompt.
 * `stop`: a main session's Stop is `all_done` when none of its workers still runs, else `turn_end`; a worker's own stop
 * (it carries an agent id) is none. When the ledger cannot be read the answer is `turn_end`.
 */
export function decideSound(kind: "confirm" | "stop", input: SoundHookInput, env: Env = process.env, now = Date.now()): SoundEvent | null {
  if (kind === "confirm") {
    const type = input.notification_type;
    return type === undefined || type === "permission_prompt" ? "confirm" : null;
  }
  if (typeof input.agent_id === "string" && input.agent_id) return null;
  try {
    return workersRunning(input, env, now) ? "turn_end" : "all_done";
  } catch {
    return "turn_end"; // unknown is not "all done": a wrong ending is worse than a missed one
  }
}
