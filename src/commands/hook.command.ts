import { readFileSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { HOST_SESSION_ENV, isHostOwnedElsewhereSafe } from "../host/host.owned.ts";
import { contextNudge } from "../policy/context.nudge.ts";
import { beatKey, hookBeat, writeBeat } from "../policy/heartbeat.ts";
import { noteTaskStop } from "../policy/heartbeat.stop.ts";
import { drainResult } from "../policy/policy.drain.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { decideInProcess } from "../policy/policy.eval.process.ts";
import type { HookInput, PolicyResult } from "../policy/policy.types.ts";
import { appendAudit, auditLine, safe, type AuditLine } from "./hook.audit.ts";
import { readStdin, StdinTooLargeError, TOO_LARGE_REASON } from "./hook.stdin.ts";

export { appendAudit, HOOK_AUDIT_MAX_BYTES, safe, type AuditLine } from "./hook.audit.ts";
export { HOOK_STDIN_MAX_BYTES, readStdin, StdinTooLargeError, TOO_LARGE_REASON } from "./hook.stdin.ts";

type Stage = "stdin" | "parse" | "owned" | "snapshot" | "decide";

/** Exact PreToolUse output (code.claude.com/docs/en/hooks); empty string = no decision and no context. */
function render(r: PolicyResult | null, context = ""): string {
  const decided = !!r && r.decision !== "default";
  if (!decided && !context) return "";
  const decision = decided ? { permissionDecision: r.decision, permissionDecisionReason: r.reason } : {};
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...decision, ...(context ? { additionalContext: context } : {}) } });
}

/** Reason for a call the hook failed to check. */
const FAILED_REASON = "claude-manager: the policy check failed, so this call was denied. Simplify the call or report it; details are in the policy audit";

const failName = (err: unknown) => (err as NodeJS.ErrnoException).code ?? (err as Error).name;

/** A worker's `tool` beat, written before the decision so denied calls count as activity; a failure is one stderr line. */
function beat(input: HookInput): void {
  if (input.agent_id === undefined || input.agent_id === null) return;
  try {
    const key = beatKey(input, process.env);
    if (key) writeBeat(key, input.agent_id as string, hookBeat("tool", input, process.env));
  } catch (err) {
    process.stderr.write(`claude-manager hook: heartbeat skipped (${failName(err)})\n`);
  }
}

/** The main session's context nudge, or ""; skipped on deny, and never breaks the decision (a failure is one stderr line). */
function nudge(input: HookInput, result: PolicyResult | null): string {
  if (result?.decision === "deny") return "";
  try {
    return contextNudge(input, process.env);
  } catch (err) {
    process.stderr.write(`claude-manager hook: context nudge skipped (${failName(err)})\n`);
    return "";
  }
}

/** Remembers a main session's TaskStop call for the Stop hook, which checks it succeeded (heartbeat.stop.ts); a failure is one stderr line. */
function taskStop(input: HookInput): void {
  if (input.tool_name !== "TaskStop") return;
  try {
    noteTaskStop(input, process.env);
  } catch (err) {
    process.stderr.write(`claude-manager hook: TaskStop note skipped (${failName(err)})\n`);
  }
}

function note(line: AuditLine) {
  const failure = appendAudit(line);
  if (failure) process.stderr.write(`claude-manager hook: ${failure}\n`);
}

/**
 * Double-writer guard (PLAN/10 §6.3): a host-owned session resumed from a terminal gets every tool denied.
 * A corrupt owned.json skips only this guard (one `hook-error:owned` note); the policy itself still decides.
 */
function hostOwnedResult(input: HookInput): PolicyResult | null {
  if (typeof input.session_id !== "string") return null;
  const owned = isHostOwnedElsewhereSafe(input.session_id, process.env);
  if (owned.error) {
    process.stderr.write(`claude-manager hook: host-owned guard skipped: ${owned.error}\n`);
    note(auditLine(input, { decision: "error", row: "unknown", cap: null, rule: "hook-error:owned" }));
  }
  if (!owned.owned) return null;
  const id = safe(input.session_id) ?? "<id>";
  return {
    decision: "deny", row: "unknown", cap: null, rule: "host-owned",
    reason: `This session is owned by the claude-manager host (dashboard/phone). Continue it there, or run claude-manager run --attach ${id}.`,
  };
}

/** Snapshot text; null for a host child (PTY or stdio) with no policy set up, which is normal there, so no error line. */
function readSnapshot(): string | null {
  try {
    return readFileSync(policySnapshotPath(), "utf8");
  } catch (err) {
    if (process.env[HOST_SESSION_ENV] && (err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * `claude-manager hook pre-tool-use`: stdin JSON -> stdout decision JSON. Always returns 0. A missing or unreadable
 * snapshot (no policy to apply) yields empty output plus an `error` audit line, so Claude Code's normal permission flow
 * decides. Every other error is a deny for every row, audited: a call must not skip the policy by breaking the check.
 */
export async function runPreToolUse(): Promise<number> {
  let input: HookInput = {};
  let stage: Stage = "stdin";
  let out = "";
  let audit: AuditLine | null = null;
  try {
    const raw = await readStdin();
    stage = "parse";
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    input = parsed as HookInput;
    beat(input);
    taskStop(input);
    stage = "owned";
    let result = hostOwnedResult(input) ?? drainResult(input, process.env);
    if (!result) {
      stage = "snapshot";
      const text = readSnapshot();
      const snap = text === null ? null : parseSnapshot(text);
      stage = "decide";
      result = snap && decideInProcess(input, snap);
    }
    out = render(result, nudge(input, result));
    if (result && result.decision !== "default") audit = auditLine(input, result);
  } catch (err) {
    if (err instanceof StdinTooLargeError) {
      const denied: PolicyResult = { decision: "deny", row: "unknown", cap: null, rule: "stdin-too-large", reason: TOO_LARGE_REASON };
      process.stdout.write(render(denied));
      note(auditLine(input, denied));
      return 0;
    }
    const open = stage === "snapshot";
    const denied: PolicyResult = { decision: "deny", row: "unknown", cap: null, rule: `hook-error:${stage}`, reason: FAILED_REASON };
    out = open ? "" : render(denied);
    // Name and stage only: JSON.parse messages can quote the input.
    process.stderr.write(`claude-manager hook: ${stage} failed (${failName(err)}); ${open ? "using normal permissions" : "denied"}\n`);
    audit = auditLine(input, open ? { ...denied, decision: "error" } : denied);
  }
  if (audit) note(audit);
  process.stdout.write(out);
  return 0;
}

const LIFECYCLE_EVENTS = ["session-start", "subagent-start", "pre-compact", "stop", "session-end"] as const;

/**
 * Entry for `claude-manager hook <event>`: `pre-tool-use`, `sleep` (sleep mode), a brain lifecycle event, `term` (PTY
 * ledger), `subagent-beat` / `subagent-stop` (worker heartbeats), `permission-request` (PTY approval relay) or `user-prompt-submit` (owner orders).
 */
export async function runHook(args: string[]): Promise<number> {
  if (args[0] === "sleep") return (await import("./hook.sleep.ts")).runSleepHook();
  if (args[0] === "handback") return (await import("./hook.handback.ts")).runHandbackHook(args.slice(1));
  if (args[0] === "user-prompt-submit") return (await import("./hook.prompt.ts")).runPromptHook();
  if (args[0] === "subagent-beat") return (await import("./hook.subagent.ts")).runSubagentBeatHook();
  if (args[0] === "subagent-stop") return (await import("./hook.subagent.ts")).runSubagentStopHook();
  if (args[0] === "term") return (await import("./hook.term.ts")).runTermHook();
  if (args[0] === "permission-request") return (await import("./hook.permission.ts")).runPermissionHook(args.slice(1));
  const lifecycle = LIFECYCLE_EVENTS.find((e) => e === args[0]);
  if (lifecycle) return (await import("./hook.lifecycle.ts")).runLifecycleHook(lifecycle, args.slice(1));
  if (args[0] !== "pre-tool-use") {
    throw new CliError(`unknown hook event "${args[0] ?? ""}". Supported: pre-tool-use, sleep, handback, term, subagent-beat, subagent-stop, permission-request, user-prompt-submit, ${LIFECYCLE_EVENTS.join(", ")}.`);
  }
  return runPreToolUse();
}
