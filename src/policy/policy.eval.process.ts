import { appendAudit, auditLine } from "../commands/hook.audit.ts";
import { decide, nodePolicyFs, promptRule } from "./policy.eval.ts";
import type { HookInput, OnUnreadable, PolicyEnv, PolicyResult, PolicySnapshot } from "./policy.types.ts";

/** This process's env for the evaluator; `over` wins (the host passes the worker's own CLAUDE_PROJECT_DIR, not the host's). */
const processEnv = (over: PolicyEnv): PolicyEnv => ({
  CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CLAUDE_CODE_TMPDIR: process.env.CLAUDE_CODE_TMPDIR,
  CLAUDE_MANAGER_HOST_SESSION: process.env.CLAUDE_MANAGER_HOST_SESSION, CLAUDE_MANAGER_CONFIG_UNTRUSTED: process.env.CLAUDE_MANAGER_CONFIG_UNTRUSTED, ...over,
});

/** One stderr line and one audit line. The error's name only: its message holds a path. */
const unreadable = (input: HookInput): OnUnreadable => (what, err) => {
  process.stderr.write(`claude-manager hook: ${what} file ignored (${(err as Error).name}); nothing in it applies to this call\n`);
  const failure = appendAudit(auditLine(input, { decision: "error", row: "unknown", cap: null, rule: `hook-error:${what}` }));
  if (failure) process.stderr.write(`claude-manager hook: ${failure}\n`);
};

/** `decide` (PreToolUse) with the real filesystem and this process's env. */
export function decideInProcess(input: HookInput, snap: PolicySnapshot, env: PolicyEnv = {}): PolicyResult {
  return decide(input, snap, nodePolicyFs, processEnv(env), new Date(), unreadable(input));
}

/** `promptRule` with the real filesystem and this process's env: the one check both PermissionRequest callers share. */
export function promptRuleInProcess(input: HookInput, snap: PolicySnapshot, env: PolicyEnv = {}): string | null {
  return promptRule(input, snap, nodePolicyFs, processEnv(env), new Date(), unreadable(input));
}
