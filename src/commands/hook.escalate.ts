import { beatKey } from "../policy/heartbeat.ts";
import type { HookInput, PolicyResult } from "../policy/policy.types.ts";
import { escalation } from "../verify/verify.escalate.ts";

// PreToolUse on Agent|Task (plan §6 P2-D): a manager relaunching a brief that failed twice on a weaker model is told to use opus.
// Sync and local (one small file read), so it fits the hook's 5 s budget; the caller treats any throw as no decision (fail open).

/** Audit row and rule id of the denial. */
const ESCALATE_ROW = "verify";
const ESCALATE_RULE = "verify.escalate";

/** The denial for a manager's Agent launch, or null (not a launch, a worker's launch, no key, or no repeated failure). */
export function escalationResult(input: HookInput, env: Record<string, string | undefined>): PolicyResult | null {
  if ((input.tool_name !== "Agent" && input.tool_name !== "Task") || (input.agent_id !== undefined && input.agent_id !== null)) return null;
  const key = beatKey(input, env);
  const reason = key ? escalation(key, input.tool_input) : null;
  return reason ? { decision: "deny", row: ESCALATE_ROW, cap: null, rule: ESCALATE_RULE, reason } : null;
}
