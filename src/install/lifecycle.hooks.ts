import { hookCommand, HOOK_TIMEOUT_SECONDS } from "../policy/policy.hook.ts";
import type { ExtraHook, HookEvent } from "./settings.hooks.ts";

/**
 * The brain lifecycle hooks (PLAN/10 §7.4): Claude Code event -> `claude-manager hook <name>`; Stop runs in the
 * background. UserPromptSubmit records owner orders (v1.0.0, hook.prompt.ts); it needs no `--main`, and runs in the
 * background too: it never blocks or answers the prompt, and `async` is available on every `type: "command"` hook
 * (code.claude.com/docs/en/hooks, "Run hooks in the background", checked 2026-11-29). An order lands a few ms after the
 * prompt; a tool call before that just asks.
 */
const LIFECYCLE: { event: HookEvent; name: string; async?: boolean; main?: false; extra?: string[] }[] = [
  { event: "SessionStart", name: "session-start" },
  { event: "PreCompact", name: "pre-compact" },
  { event: "Stop", name: "stop", async: true },
  // Hand-back guard (v2.2.0, hook.handback.ts): synchronous, since only a blocking Stop hook can return `decision: "block"`.
  { event: "Stop", name: "handback" }, // `--main`: only a manager session is pushed back
  { event: "SessionEnd", name: "session-end" },
  { event: "UserPromptSubmit", name: "user-prompt-submit", async: true, main: false },
  // Workers never prompt the owner: their permission prompts are denied back to the manager (hook.permission.ts).
  { event: "PermissionRequest", name: "permission-request", main: false, extra: ["--workers-only"] },
  { event: "SubagentStart", name: "subagent-start", main: false },
  // Worker `start` beat (v2.1.0, hook.subagent.ts): its own group beside the identity hook; the `stop` beat follows.
  { event: "SubagentStart", name: "subagent-beat", main: false },
  { event: "SubagentStop", name: "subagent-stop", async: true, main: false },
];

/**
 * Ten groups (no matcher: every source/trigger), each `hook <name> [--main <agent>]` through `hookCommand`, so they use
 * the live binary or the dev opt-in. Distinct from the sleep groups (different args), so both can sit under one event.
 */
export function lifecycleHooks(execPath?: string, mainAgent?: string, devHook?: boolean): ExtraHook[] {
  return LIFECYCLE.map((h) => {
    const tail = ["hook", h.name, ...(mainAgent && h.main !== false ? ["--main", mainAgent] : []), ...(h.extra ?? [])];
    const { command, args } = hookCommand(execPath, devHook, tail);
    const entry = {
      type: "command" as const, command, args, timeout: HOOK_TIMEOUT_SECONDS,
      ...(h.async ? { async: true } : {}),
    };
    return { event: h.event, group: { hooks: [entry] } };
  });
}
