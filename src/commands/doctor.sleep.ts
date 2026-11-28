import type { Config } from "../config/config.store.ts";
import { loadManifest, type PolicyRecord } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { claudeVersionAtLeast } from "../policy/policy.hook.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import type { RoutingCheck } from "./doctor.routing.ts";

/** First Claude Code release that honours `permissions.denyInsteadOfPrompting`. */
export const MIN_DENY_INSTEAD_VERSION = "2.1.319";

/** FAIL line when a recorded sleep hook group is no longer in the settings file as we wrote it; null when all are intact or unreadable. */
async function checkSleepHooks(rec: PolicyRecord | undefined): Promise<RoutingCheck | null> {
  if (!rec?.extraHooks?.length) return null;
  let settings: Record<string, unknown>;
  try {
    settings = parseSettings(await readText(rec.settingsPath), rec.settingsPath);
  } catch {
    return null; // checkPolicy already reports an unreadable settings file
  }
  const hooks = (settings.hooks ?? {}) as Record<string, unknown>;
  const intact = rec.extraHooks.every((x) => {
    const groups = hooks[x.event];
    return Array.isArray(groups) && groups.some((g) => Bun.deepEquals(g, x.group));
  });
  return intact ? null : {
    ok: false,
    label: `sleep hook missing or edited in ${rec.settingsPath}: prompts may hang while you sleep. Run claude-manager sleep off, then sleep on again`,
  };
}

/**
 * Doctor lines for owner sleep mode; empty while no sleep is set, so doctor stays short when the mode is off.
 * `claudeVersion` and `rec` are injectable so tests never spawn `claude` or read the manifest; `rec` defaults to the installed policy record.
 */
export async function checkSleep(
  config: Config,
  opts: { now?: Date; claudeVersion?: () => Promise<string | null>; rec?: PolicyRecord } = {},
): Promise<RoutingCheck[]> {
  const sleep = config.policy?.sleep;
  if (!sleep) return [];
  const at = clockOf(sleep.until);
  const expired = (opts.now ?? new Date()).getTime() >= Date.parse(sleep.until);
  const out: RoutingCheck[] = [expired
    ? { ok: "warn", label: `sleep mode ended at ${at} but prompts are still denied. Run "claude-manager sleep off" to restore prompts` }
    : { ok: "warn", label: `sleep mode on until ${at}: every Claude Code session on this machine denies instead of prompting` }];
  const hooks = await checkSleepHooks(opts.rec ?? (await loadManifest()).policy);
  if (hooks) out.push(hooks);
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
