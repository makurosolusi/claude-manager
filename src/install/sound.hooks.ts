import { hookCommand, HOOK_TIMEOUT_SECONDS } from "../policy/policy.hook.ts";
import type { ExtraHook } from "./settings.hooks.ts";

/**
 * The notification-sound hooks: `hook sound confirm` on PermissionRequest, `hook sound stop` on Stop. Always installed;
 * the hook reads config and does nothing while every sound is off. Async, so Claude never waits for it. PermissionRequest
 * (not the permission_prompt Notification) because it fires the moment the dialog opens; the Notification comes after
 * about six seconds of waiting. This group prints nothing, so it never decides; the relay's group (term.hooks.ts) has other args.
 */
export function soundHooks(execPath?: string, devHook?: boolean): ExtraHook[] {
  const one = (kind: string) => {
    const { command, args } = hookCommand(execPath, devHook, ["hook", "sound", kind]);
    return { type: "command" as const, command, args, timeout: HOOK_TIMEOUT_SECONDS, async: true };
  };
  return [
    { event: "PermissionRequest", group: { hooks: [one("confirm")] } },
    { event: "Stop", group: { hooks: [one("stop")] } },
  ];
}
