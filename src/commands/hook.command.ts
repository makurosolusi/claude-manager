import { readFileSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { HOST_SESSION_ENV, isHostOwnedElsewhereSafe } from "../host/host.owned.ts";
import { drainResult } from "../policy/policy.drain.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../policy/policy.eval.ts";
import type { HookInput, PolicyResult } from "../policy/policy.types.ts";
import { appendAudit, auditLine, safe, type AuditLine } from "./hook.audit.ts";

export { appendAudit, HOOK_AUDIT_MAX_BYTES, safe, type AuditLine } from "./hook.audit.ts";

/** Stdin larger than this is denied, never let through unchecked: 16 MB still fits a large legitimate Write. */
export const HOOK_STDIN_MAX_BYTES = 16 * 1024 * 1024;
/** PreToolUse reason for an input over the cap (it can't be checked, so it never runs). */
export const TOO_LARGE_REASON = "claude-manager: hook input too large to check; denied";

/** Stdin over HOOK_STDIN_MAX_BYTES: the callers deny instead of failing open. */
export class StdinTooLargeError extends Error {
  override name = "StdinTooLargeError";
}

type Stage = "stdin" | "parse" | "owned" | "snapshot" | "decide";

/** Reads at most cap+1 bytes of stdin and throws when the input is over the cap. */
export async function readStdin(): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = Bun.stdin.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > HOOK_STDIN_MAX_BYTES) throw new StdinTooLargeError(`stdin exceeds ${HOOK_STDIN_MAX_BYTES} bytes`);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined); // already closed or discarded: nothing left to release
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Exact PreToolUse output (code.claude.com/docs/en/hooks); empty string = no decision. */
function render(r: PolicyResult): string {
  if (r.decision === "default") return "";
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: r.decision, permissionDecisionReason: r.reason },
  });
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
 * `claude-manager hook pre-tool-use`: stdin JSON -> stdout decision JSON. Always returns 0 (fail-open, spec §11.5):
 * any error yields empty output plus an `error` audit line, so Claude Code falls back to its normal permission flow.
 * Stdin over the cap is the exception: it is denied, so padding a call can't skip the policy.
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
    stage = "owned";
    let result = hostOwnedResult(input) ?? drainResult(input, process.env);
    if (!result) {
      stage = "snapshot";
      const text = readSnapshot();
      stage = "decide";
      result = text === null ? null : decide(input, parseSnapshot(text), nodePolicyFs, {
        CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR, HOME: process.env.HOME, CLAUDE_CODE_TMPDIR: process.env.CLAUDE_CODE_TMPDIR,
        CLAUDE_MANAGER_HOST_SESSION: process.env.CLAUDE_MANAGER_HOST_SESSION,
      });
    }
    out = result ? render(result) : "";
    if (result && result.decision !== "default") audit = auditLine(input, result);
  } catch (err) {
    if (err instanceof StdinTooLargeError) {
      const denied: PolicyResult = { decision: "deny", row: "unknown", cap: null, rule: "stdin-too-large", reason: TOO_LARGE_REASON };
      process.stdout.write(render(denied));
      note(auditLine(input, denied));
      return 0;
    }
    out = "";
    // Name and stage only: JSON.parse messages can quote the input.
    process.stderr.write(`claude-manager hook: ${stage} failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); using normal permissions\n`);
    audit = auditLine(input, { decision: "error", row: "unknown", cap: null, rule: `hook-error:${stage}` });
  }
  if (audit) note(audit);
  process.stdout.write(out);
  return 0;
}

const LIFECYCLE_EVENTS = ["session-start", "subagent-start", "pre-compact", "stop", "session-end"] as const;

/**
 * Entry for `claude-manager hook <event>`: `pre-tool-use`, `sleep` (sleep mode), a brain lifecycle event, `term` (PTY
 * ledger), `permission-request` (PTY approval relay) or `user-prompt-submit` (owner orders).
 */
export async function runHook(args: string[]): Promise<number> {
  if (args[0] === "sleep") return (await import("./hook.sleep.ts")).runSleepHook();
  if (args[0] === "user-prompt-submit") return (await import("./hook.prompt.ts")).runPromptHook();
  if (args[0] === "term") return (await import("./hook.term.ts")).runTermHook();
  if (args[0] === "permission-request") return (await import("./hook.permission.ts")).runPermissionHook(args.slice(1));
  const lifecycle = LIFECYCLE_EVENTS.find((e) => e === args[0]);
  if (lifecycle) return (await import("./hook.lifecycle.ts")).runLifecycleHook(lifecycle, args.slice(1));
  if (args[0] !== "pre-tool-use") {
    throw new CliError(`unknown hook event "${args[0] ?? ""}". Supported: pre-tool-use, sleep, term, permission-request, user-prompt-submit, ${LIFECYCLE_EVENTS.join(", ")}.`);
  }
  return runPreToolUse();
}
