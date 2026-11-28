import { MANAGERS_DEFAULTS } from "../config/config.managers.ts";
import { hookCommand, hookGroup, HOOK_TIMEOUT_SECONDS } from "../policy/policy.hook.ts";
import { lifecycleHooks } from "./lifecycle.hooks.ts";
import type { HookGroup } from "./settings.hooks.ts";

/** Events `hook term` ledgers (v0.6.2); Notification only for the two prompts the host acts on. */
const TERM_EVENTS = ["SubagentStart", "SubagentStop", "UserPromptSubmit", "Stop", "Notification"] as const;
export const TERM_NOTIFY_MATCHER = "permission_prompt|idle_prompt";
const TERM_ARGS = ["hook", "term"];
const PERMISSION_ARGS = ["hook", "permission-request"];
/** Claude Code's hook timeout must outlast the relay's own wait (relayTimeoutMs) so the hook ends by itself. */
const PERMISSION_TIMEOUT_MARGIN_S = 90;

export interface TermSettingsOptions {
  permissionRelay?: boolean;
  /** Config `approvalTimeoutMin`, passed to the relay as `--timeout-min` so the hook never loads config. */
  approvalTimeoutMin?: number;
  devHook?: boolean;
}

/** The `--settings` object for a PTY child: `{ hooks: { <event>: HookGroup[] } }`; JSON.stringify it for the flag. */
export interface TermSettings {
  hooks: Record<string, HookGroup[]>;
}

/**
 * Hooks for a PTY (TUI) child. The lifecycle groups and the policy PreToolUse group are built by the same functions as
 * the installed ones, so their command strings are identical and Claude Code dedupes them (spike N3). Then one
 * `hook term` group per ledgered event and, with `permissionRelay`, the PermissionRequest relay group.
 */
export function termSettings(execPath: string | undefined, mainAgent: string | undefined, opts: TermSettingsOptions = {}): TermSettings {
  const hooks: Record<string, HookGroup[]> = {};
  const add = (event: string, group: HookGroup) => (hooks[event] ??= []).push(group);
  add("PreToolUse", hookGroup(execPath, opts.devHook));
  for (const h of lifecycleHooks(execPath, mainAgent, opts.devHook)) add(h.event, h.group);
  const term = hookCommand(execPath, opts.devHook, TERM_ARGS);
  for (const event of TERM_EVENTS) {
    const entry = { type: "command" as const, command: term.command, args: [...term.args], timeout: HOOK_TIMEOUT_SECONDS };
    add(event, { ...(event === "Notification" ? { matcher: TERM_NOTIFY_MATCHER } : {}), hooks: [entry] });
  }
  if (opts.permissionRelay) {
    const min = opts.approvalTimeoutMin ?? MANAGERS_DEFAULTS.approvalTimeoutMin;
    const relay = hookCommand(execPath, opts.devHook, [...PERMISSION_ARGS, "--timeout-min", String(min)]);
    add("PermissionRequest", { hooks: [{ type: "command", command: relay.command, args: relay.args, timeout: min * 60 + PERMISSION_TIMEOUT_MARGIN_S }] });
  }
  return { hooks };
}
