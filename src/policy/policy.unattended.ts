import { CAP_NOUN } from "./policy.sleep.ts";
import { baseName, type Call, shellCalls, withScripts } from "./policy.shell.ts";
import { callsApi, cliTails, namesAddress } from "./policy.three.ts";
import type { HookInput, PolicyEnv, PolicyResult } from "./policy.types.ts";

// Unattended job runs (D8): nobody is there to answer, so an Ask on push, deploy or release (all the `push` cap) is a
// deny. A cell the owner set to allow is untouched. Hook fast path: no I/O.

/** The host sets this to "1" on a manager it starts for a job run; the policy hook then reads it from its env. */
export const UNATTENDED_ENV = "CLAUDE_MANAGER_UNATTENDED";

/** A page a job run reads must not talk it into a schedule that never ends. */
export const UNATTENDED_NO_SCHEDULE = "claude-manager: a scheduled run can't make or change schedules; name it in your job report.";

/** Every `jobs` subcommand that makes, changes, starts, stops or deletes a job; `list`, `show`, `runs` and `report` stay. */
const JOB_WRITES = new Set(["add", "ask", "edit", "run", "pause", "resume", "extend", "rm"]);
/** A `jobs.…` operation of `app change` or app_change that isn't a read or the run's own report. */
const isJobWriteOp = (op: unknown): boolean => typeof op === "string" && /^jobs\.(?!(?:list|show|runs|report)$)/.test(op);
const JOBS_API_RE = /\/api\/jobs(?![\w-])/;
const plain = (words: string[]) => words.filter((w) => !w.startsWith("-"));

function callChangesJobs({ argv }: Call): boolean {
  if (callsApi(baseName(argv[0] ?? ""), argv) && argv.some((w) => namesAddress(JOBS_API_RE, w))) return true;
  return cliTails(argv).some(([cmd, ...args]) => {
    const [first, second] = plain(args);
    if (cmd === "jobs") return JOB_WRITES.has(first ?? "");
    return cmd === "app" && first === "change" && isJobWriteOp(second);
  });
}

/** `job_add`, app_change on a job, or a shell call that writes jobs through the CLI or the dashboard's API. */
function changesSchedule(input: HookInput): boolean {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  if (tool === "mcp__cm__job_add") return true;
  const ti = input.tool_input as { command?: unknown; op?: unknown } | null | undefined;
  if (tool === "mcp__cm__app_change") return isJobWriteOp(ti?.op);
  if (!["Bash", "Monitor", "PowerShell"].includes(tool) || typeof ti?.command !== "string") return false;
  return withScripts(shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh")).some(callChangesJobs);
}

/** Only an attended main session makes or changes a schedule; holds at every protection level. */
export function scheduleDeny(input: HookInput, row: string, main: boolean, env: PolicyEnv): PolicyResult | null {
  const unattended = env.CLAUDE_MANAGER_UNATTENDED === "1";
  if ((main && !unattended) || !changesSchedule(input)) return null;
  return {
    decision: "deny", row, cap: null, rule: unattended ? "unattended:job-add" : "worker:job-add",
    reason: unattended ? UNATTENDED_NO_SCHEDULE : "claude-manager: only your manager can make or change schedules, for what the owner asked. Stop this step and report it to your manager.",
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
