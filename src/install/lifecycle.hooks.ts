import { hookCommand, HOOK_TIMEOUT_SECONDS } from "../policy/policy.hook.ts";
import type { ExtraHook, HookEvent } from "./settings.hooks.ts";

/**
 * The brain lifecycle and verification hooks (PLAN/10 §7.4): Claude Code event -> `claude-manager hook <name>`; the brain
 * Stop runs in the background. Only the verification groups may block (a reshape, the done gate); none asks or denies a
 * tool; the owner-order hook comes with protection (policy.compile.ts).
 */
const LIFECYCLE: { event: HookEvent; name: string; async?: boolean; main?: false; matcher?: string }[] = [
  { event: "SessionStart", name: "session-start" },
  { event: "PreCompact", name: "pre-compact" },
  { event: "Stop", name: "stop", async: true },
  { event: "SessionEnd", name: "session-end" },
  // Sync (unlike the async order hook): its additionalContext must reach the prompt. Prints nothing for non-managers.
  { event: "UserPromptSubmit", name: "prompt-context" },
  { event: "SubagentStart", name: "subagent-start", main: false },
  // Worker `start` beat (v2.1.0, hook.subagent.ts): its own group beside the identity hook; the `stop` beat follows.
  { event: "SubagentStart", name: "subagent-beat", main: false },
  { event: "SubagentStop", name: "subagent-stop", async: true, main: false },
  // Verification (hook.verify.ts), sync groups beside the async beat and brain groups (critic item 5): the claim check
  // may block a worker once for a reshape, the Stop gate may block the manager, and PostToolUse hands a foreground
  // manager its label (a background launch returns at once; its label arrives on UserPromptSubmit).
  { event: "SubagentStop", name: "verify-subagent" }, // --main: the parent-is-a-manager signal (hook.verify.ts)
  { event: "Stop", name: "verify-stop" },
  { event: "PostToolUse", name: "verify-post", matcher: "Agent|Task" },
];

/**
 * Eleven groups (no matcher but PostToolUse's Agent|Task: every source/trigger), each `hook <name> [--main <agent>]` through `hookCommand`, so they use
 * the live binary or the dev opt-in. Distinct from the sleep groups (different args), so both can sit under one event.
 */
export function lifecycleHooks(execPath?: string, mainAgent?: string, devHook?: boolean): ExtraHook[] {
  return LIFECYCLE.map((h) => {
    const tail = ["hook", h.name, ...(mainAgent && h.main !== false ? ["--main", mainAgent] : [])];
    const { command, args } = hookCommand(execPath, devHook, tail);
    const entry = {
      type: "command" as const, command, args, timeout: HOOK_TIMEOUT_SECONDS,
      ...(h.async ? { async: true } : {}),
    };
    return { event: h.event, group: { ...(h.matcher ? { matcher: h.matcher } : {}), hooks: [entry] } };
  });
}
