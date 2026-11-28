import { hookCommand, HOOK_TIMEOUT_SECONDS } from "../policy/policy.hook.ts";
import type { ExtraHook, HookEvent } from "./settings.hooks.ts";

/** The brain lifecycle hooks (PLAN/10 §7.4): Claude Code event -> `claude-manager hook <name>`; Stop runs in the background. */
const LIFECYCLE: { event: HookEvent; name: string; async?: boolean }[] = [
  { event: "SessionStart", name: "session-start" },
  { event: "PreCompact", name: "pre-compact" },
  { event: "Stop", name: "stop", async: true },
  { event: "SessionEnd", name: "session-end" },
];

/**
 * Four groups (no matcher: every source/trigger), each `hook <name> --main <agent>` through `hookCommand`, so they use the
 * live binary or the dev opt-in. Distinct from the sleep groups (different args), so both can sit under one event.
 */
export function lifecycleHooks(execPath?: string, mainAgent?: string, devHook?: boolean): ExtraHook[] {
  return LIFECYCLE.map((h) => {
    const tail = ["hook", h.name, ...(mainAgent ? ["--main", mainAgent] : [])];
    const { command, args } = hookCommand(execPath, devHook, tail);
    const entry = { type: "command" as const, command, args, timeout: HOOK_TIMEOUT_SECONDS, ...(h.async ? { async: true } : {}) };
    return { event: h.event, group: { hooks: [entry] } };
  });
}
