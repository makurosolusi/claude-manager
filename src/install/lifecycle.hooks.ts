import { hookCommand, HOOK_TIMEOUT_SECONDS } from "../policy/policy.hook.ts";
import type { ExtraHook, HookEvent } from "./settings.hooks.ts";

/**
 * The brain lifecycle hooks (PLAN/10 §7.4): Claude Code event -> `claude-manager hook <name>`; Stop runs in the
 * background. None of them asks or denies anything; the owner-order hook comes with protection (policy.compile.ts).
 */
const LIFECYCLE: { event: HookEvent; name: string; async?: boolean; main?: false }[] = [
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
];

/**
 * Eight groups (no matcher: every source/trigger), each `hook <name> [--main <agent>]` through `hookCommand`, so they use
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
    return { event: h.event, group: { hooks: [entry] } };
  });
}
