import { decide, nodePolicyFs } from "./policy.eval.ts";
import type { HookInput, PolicyResult, PolicySnapshot } from "./policy.types.ts";

/** `decide` (PreToolUse) with the real filesystem and this process's env. */
export function decideInProcess(input: HookInput, snap: PolicySnapshot): PolicyResult {
  const { CLAUDE_PROJECT_DIR, HOME, CLAUDE_MANAGER_HOST_SESSION, CLAUDE_MANAGER_UNATTENDED, CI } = process.env;
  return decide(input, snap, nodePolicyFs, { CLAUDE_PROJECT_DIR, HOME, CLAUDE_MANAGER_HOST_SESSION, CLAUDE_MANAGER_UNATTENDED, CI }, new Date(), (what, err) => {
    process.stderr.write(`claude-manager hook: ${what} file ignored (${(err as Error).name}); nothing in it applies to this call\n`);
  });
}
