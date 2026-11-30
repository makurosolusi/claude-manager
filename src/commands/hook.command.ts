import { CliError } from "../cli.error.ts";
import { contextNudge } from "../policy/context.nudge.ts";
import { beatKey, hookBeat, writeBeat } from "../policy/heartbeat.ts";
import { noteTaskStop } from "../policy/heartbeat.stop.ts";
import { drainResult } from "../policy/policy.drain.ts";
import { decideInProcess } from "../policy/policy.eval.process.ts";
import type { HookInput, PolicyResult } from "../policy/policy.types.ts";
import { appendAudit, auditLine, safe } from "./hook.audit.ts";
import { loadSnapshot } from "./hook.snapshot.blocks.ts";
import { readStdin } from "./hook.stdin.ts";

export { appendAudit, HOOK_AUDIT_MAX_BYTES, safe, type AuditLine } from "./hook.audit.ts";
export { HOOK_STDIN_MAX_BYTES, readStdin, StdinTooLargeError } from "./hook.stdin.ts";

/** Exact PreToolUse output (code.claude.com/docs/en/hooks); empty string = no decision and no context. */
function render(r: PolicyResult | null, context: string): string {
  const decided = !!r && r.decision !== "default";
  if (!decided && !context) return "";
  const decision = decided ? { permissionDecision: r.decision, permissionDecisionReason: r.reason } : {};
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...decision, ...(context ? { additionalContext: context } : {}) } });
}

/** A worker's `tool` beat, written before the decision so denied calls count as activity. */
function beat(input: HookInput): void {
  if (input.agent_id === undefined || input.agent_id === null) return;
  const key = beatKey(input, process.env);
  if (key) writeBeat(key, input.agent_id as string, hookBeat("tool", input, process.env));
}

/** The call's record: a decision, or a notice (`notice:push`) naming the agent; a failed write never changes the call. */
function record(input: HookInput, r: PolicyResult): void {
  if (r.notice) appendAudit({ ...auditLine(input, { ...r, decision: "notice" }), role: safe(input.agent_type) ?? r.row });
  else if (r.decision !== "default") appendAudit(auditLine(input, r));
}

/**
 * `claude-manager hook pre-tool-use`: stdin JSON -> stdout decision JSON. Always returns 0, and any failure is silence:
 * Claude Code's own permission flow decides. With protection off no decision is printed (a cell the owner set and an
 * owner's worker stop aside), only the main session's context nudge; with it on a failure is also one stderr line.
 */
export async function runPreToolUse(): Promise<number> {
  const snap = loadSnapshot();
  const guard = !!snap && snap.protect !== "off";
  const attempt = <T>(what: string, fn: () => T): T | null => {
    try {
      return fn();
    } catch (err) {
      // Name only: error messages can quote the input.
      if (guard) process.stderr.write(`claude-manager hook: ${what} skipped (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
      return null;
    }
  };
  const raw = await readStdin().catch((err: unknown) => attempt("input", (): string => { throw err; }));
  const input = raw === null ? null : attempt("input", () => JSON.parse(raw) as HookInput | null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return 0;
  attempt("heartbeat", () => beat(input));
  if (input.tool_name === "TaskStop") attempt("TaskStop note", () => noteTaskStop(input, process.env));
  const result = attempt("drain check", () => drainResult(input, process.env)) ?? (snap && attempt("policy check", () => decideInProcess(input, snap)));
  const context = result?.decision === "deny" ? "" : (attempt("context nudge", () => contextNudge(input, process.env)) ?? "");
  process.stdout.write(render(result, context));
  if (result) attempt("audit", () => record(input, result));
  return 0;
}

const LIFECYCLE_EVENTS = ["session-start", "subagent-start", "pre-compact", "stop", "session-end"] as const;
/** Hooks 2.x installed; a session started before an update still runs them, so they answer nothing instead of failing. */
const RETIRED = ["handback"];

/**
 * Entry for `claude-manager hook <event>`: `pre-tool-use`, `sleep` (sleep mode), a brain lifecycle event, `term` (PTY
 * ledger), `subagent-beat` / `subagent-stop` (worker heartbeats), `permission-request` (PTY approval relay) or `user-prompt-submit` (owner orders).
 */
export async function runHook(args: string[]): Promise<number> {
  if (args[0] === "pre-tool-use") return runPreToolUse();
  if (args[0] === "sleep") return (await import("./hook.sleep.ts")).runSleepHook();
  if (args[0] === "user-prompt-submit") return (await import("./hook.prompt.ts")).runPromptHook();
  if (args[0] === "subagent-beat") return (await import("./hook.subagent.ts")).runSubagentBeatHook();
  if (args[0] === "subagent-stop") return (await import("./hook.subagent.ts")).runSubagentStopHook();
  if (args[0] === "term") return (await import("./hook.term.ts")).runTermHook();
  if (args[0] === "permission-request") return (await import("./hook.permission.ts")).runPermissionHook(args.slice(1));
  const lifecycle = LIFECYCLE_EVENTS.find((e) => e === args[0]);
  if (lifecycle) return (await import("./hook.lifecycle.ts")).runLifecycleHook(lifecycle, args.slice(1));
  if (RETIRED.includes(args[0] ?? "")) return 0;
  throw new CliError(`unknown hook event "${args[0] ?? ""}". Supported: pre-tool-use, sleep, term, subagent-beat, subagent-stop, permission-request, user-prompt-submit, ${LIFECYCLE_EVENTS.join(", ")}.`);
}
