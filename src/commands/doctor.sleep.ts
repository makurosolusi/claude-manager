import type { Config } from "../config/config.store.ts";
import { claudeVersionAtLeast } from "../policy/policy.hook.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import type { RoutingCheck } from "./doctor.routing.ts";

/** First Claude Code release that honours `permissions.denyInsteadOfPrompting`. */
export const MIN_DENY_INSTEAD_VERSION = "2.1.319";

/**
 * Doctor lines for owner sleep mode; empty while no sleep is set, so doctor stays short when the mode is off.
 * `claudeVersion` is injectable so tests never spawn `claude`.
 */
export async function checkSleep(
  config: Config,
  opts: { now?: Date; claudeVersion?: () => Promise<string | null> } = {},
): Promise<RoutingCheck[]> {
  const sleep = config.policy?.sleep;
  if (!sleep) return [];
  const at = clockOf(sleep.until);
  const expired = (opts.now ?? new Date()).getTime() >= Date.parse(sleep.until);
  const out: RoutingCheck[] = [expired
    ? { ok: "warn", label: `sleep mode ended at ${at} but prompts are still denied. Run "claude-manager sleep off" to restore prompts` }
    : { ok: "warn", label: `sleep mode on until ${at}: every Claude Code session on this machine denies instead of prompting` }];
  const { ok, version } = await claudeVersionAtLeast(MIN_DENY_INSTEAD_VERSION, opts.claudeVersion);
  if (ok === null) out.push({ ok: true, label: `could not read the Claude Code version; sleep mode needs ${MIN_DENY_INSTEAD_VERSION}+ for denyInsteadOfPrompting` });
  else if (!ok) {
    out.push({
      ok: "warn",
      label: `sleep mode needs Claude Code ${MIN_DENY_INSTEAD_VERSION}+ for denyInsteadOfPrompting (found ${version}); older versions may hang on prompts while you sleep`,
    });
  } else out.push({ ok: true, label: `Claude Code ${version} supports denyInsteadOfPrompting` });
  return out;
}
