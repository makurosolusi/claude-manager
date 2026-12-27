import { CAP_NOUN } from "./policy.sleep.ts";
import { shellCalls } from "./policy.shell.ts";
import { cliTails } from "./policy.three.ts";
import type { HookInput, PolicyEnv, PolicyResult } from "./policy.types.ts";

// Unattended job runs (D8): nobody is there to answer, so an Ask on push, deploy or release (all the `push` cap) is a
// deny. A cell the owner set to allow is untouched. Hook fast path: no I/O.

/** The host sets this to "1" on a manager it starts for a job run; the policy hook then reads it from its env. */
export const UNATTENDED_ENV = "CLAUDE_MANAGER_UNATTENDED";

/** A page a job run reads must not talk it into a schedule that never ends. */
export const UNATTENDED_NO_SCHEDULE = "claude-manager: a scheduled run can't make new schedules; name it in your job report.";

/** `job_add`, or a shell call running `claude-manager jobs ask`. */
function makesSchedule(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  if (tool === "mcp__cm__job_add") return true;
  const command = (input.tool_input as { command?: unknown } | null | undefined)?.command;
  if (!["Bash", "Monitor", "PowerShell"].includes(tool) || typeof command !== "string") return false;
  return shellCalls(command, tool === "PowerShell" ? "ps" : "sh")
    .some((c) => cliTails(c.argv).some(([cmd, ...args]) => cmd === "jobs" && args.find((w) => !w.startsWith("-")) === "ask"));
}

/** Only an attended main session makes a schedule from a sentence; holds at every protection level. */
export function scheduleDeny(input: HookInput, row: string, main: boolean, env: PolicyEnv): PolicyResult | null {
  const unattended = env.CLAUDE_MANAGER_UNATTENDED === "1";
  if ((main && !unattended) || !makesSchedule(input)) return null;
  return {
    decision: "deny", row, cap: null, rule: unattended ? "unattended:job-add" : "worker:job-add",
    reason: unattended ? UNATTENDED_NO_SCHEDULE : "claude-manager: only your manager schedules what the owner asked for. Stop this step and report it to your manager.",
  };
}

/** An Ask for push becomes a deny when the session is an unattended job run; everything else is unchanged. */
export function applyUnattended(result: PolicyResult, env: PolicyEnv): PolicyResult {
  if (env.CLAUDE_MANAGER_UNATTENDED !== "1" || result.decision !== "ask" || result.cap !== "push") return result;
  return {
    ...result, decision: "deny", rule: `unattended:${result.rule}`,
    reason: `claude-manager: ${CAP_NOUN.push} is owner-only in a scheduled job run (nobody is there to answer). Do not retry; name the exact command in your job report so the owner can run it.`,
  };
}
