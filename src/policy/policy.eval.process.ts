import { decide, nodePolicyFs } from "./policy.eval.ts";
import type { HookInput, PolicyEnv, PolicyResult, PolicySnapshot } from "./policy.types.ts";

/**
 * `decide` with the real filesystem and this process's env: the one call the PreToolUse and PermissionRequest hooks
 * share. `env` overrides it (the host passes the worker's own CLAUDE_PROJECT_DIR, not the host's).
 */
export function decideInProcess(input: HookInput, snap: PolicySnapshot, env: PolicyEnv = {}): PolicyResult {
  return decide(input, snap, nodePolicyFs, {
    CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR, HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CLAUDE_CODE_TMPDIR: process.env.CLAUDE_CODE_TMPDIR,
    CLAUDE_MANAGER_HOST_SESSION: process.env.CLAUDE_MANAGER_HOST_SESSION, ...env,
  });
}
