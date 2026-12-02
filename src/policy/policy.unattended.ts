import { CAP_NOUN } from "./policy.sleep.ts";
import type { PolicyEnv, PolicyResult } from "./policy.types.ts";

// Unattended job runs (D8): nobody is there to answer, so an Ask on push, deploy or release (all the `push` cap) is a
// deny. A cell the owner set to allow is untouched. Hook fast path: no I/O.

/** The host sets this to "1" on a manager it starts for a job run; the policy hook then reads it from its env. */
export const UNATTENDED_ENV = "CLAUDE_MANAGER_UNATTENDED";

/** An Ask for push becomes a deny when the session is an unattended job run; everything else is unchanged. */
export function applyUnattended(result: PolicyResult, env: PolicyEnv): PolicyResult {
  if (env.CLAUDE_MANAGER_UNATTENDED !== "1" || result.decision !== "ask" || result.cap !== "push") return result;
  return {
    ...result, decision: "deny", rule: `unattended:${result.rule}`,
    reason: `claude-manager: ${CAP_NOUN.push} is owner-only in a scheduled job run (nobody is there to answer). Do not retry; name the exact command in your job report so the owner can run it.`,
  };
}
