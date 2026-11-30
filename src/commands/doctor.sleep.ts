import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import type { Config } from "../config/config.store.ts";
import { getKey } from "../install/settings.merge.ts";
import { DENY_INSTEAD_KEY } from "../policy/policy.compile.ts";
import { loadManifest, type PolicyRecord } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { SLEEP_HOOK_ARGS, claudeVersionAtLeast } from "../policy/policy.hook.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { type ClaudeVersion, type DoctorCheck, fixRun } from "./doctor.types.ts";

const CLAUDE_UPDATE_FIX = fixRun("claude update");

/** First Claude Code release that honours `permissions.denyInsteadOfPrompting`. */
export const MIN_DENY_INSTEAD_VERSION = "2.1.319";

/** FAIL line when a recorded sleep hook group is no longer in the settings file as we wrote it; null when all are intact or unreadable. */
async function checkSleepHooks(rec: PolicyRecord | undefined): Promise<DoctorCheck | null> {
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
    label: `sleep hook missing or edited in ${rec.settingsPath}: prompts may hang while you sleep; turn sleep mode off and on again. ${fixRun("claude-manager sleep off")}, then "claude-manager sleep on"`,
  };
}

/** True when any hook group in the settings still runs `… hook sleep`, proof the key was left by sleep mode. */
function hasSleepHook(settings: Record<string, unknown>): boolean {
  const tail = SLEEP_HOOK_ARGS.join(" ");
  return Object.values((settings.hooks ?? {}) as Record<string, unknown>).some((groups) =>
    Array.isArray(groups) && groups.some((g) =>
      Array.isArray(g?.hooks) && g.hooks.some((h: { args?: unknown }) => Array.isArray(h?.args) && h.args.join(" ").endsWith(tail))));
}

/**
 * With `denyInsteadOfPrompting` on in the user settings, no sleep set and not the owner's own key (the manifest records
 * `prev: true` only for a key the owner had before us): FAIL when there is evidence sleep mode left it (a `lastSleep` or a
 * remaining `hook sleep` group), else warn, since an owner may have set it on purpose. Either way it denies every prompt.
 */
async function checkStrayDenyKey(config: Config, rec: PolicyRecord | undefined): Promise<DoctorCheck | null> {
  const path = join(claudeDir(), "settings.json");
  let settings: Record<string, unknown>;
  try {
    settings = parseSettings(await readText(path), path);
  } catch {
    return null; // checkPolicy already reports an unreadable settings file
  }
  const on = getKey(settings, DENY_INSTEAD_KEY) === true;
  if (!on || rec?.keys[DENY_INSTEAD_KEY]?.prev === true) return null;
  if (!config.policy?.lastSleep && !hasSleepHook(settings)) {
    return { ok: "warn", label: `${DENY_INSTEAD_KEY} is on in ${path}: every prompt on this machine is denied instead of asked. Fix: remove it from ${path} if you did not set it` };
  }
  return {
    ok: false,
    label: `${DENY_INSTEAD_KEY} is still on in ${path} but sleep mode is off: every prompt on this machine is denied. Fix: remove the key from ${path}, or run "claude-manager sleep on", then "claude-manager sleep off"`,
  };
}

/**
 * Doctor lines for owner sleep mode; just the stray-key check while no sleep is set, so doctor stays short when the mode is off.
 * `claudeVersion` and `rec` are injectable so tests never spawn `claude` or read the manifest; `rec` defaults to the installed policy record.
 */
export async function checkSleep(
  config: Config,
  opts: { now?: Date; claudeVersion?: ClaudeVersion; rec?: PolicyRecord } = {},
): Promise<DoctorCheck[]> {
  const sleep = config.policy?.sleep;
  if (!sleep) {
    const stray = await checkStrayDenyKey(config, opts.rec ?? (await loadManifest()).policy);
    return stray ? [stray] : [];
  }
  const at = clockOf(sleep.until);
  const expired = (opts.now ?? new Date()).getTime() >= Date.parse(sleep.until);
  const managers = sleep.scope === "managers"; // no scope = an older sleep, which covered every session
  const what = expired
    ? `sleep mode ended at ${at} but ${managers ? "managers the host starts are still denied prompts" : "prompts are still denied"}`
    : `sleep mode on until ${at}: ${managers ? "managers the host starts deny" : "every Claude Code session on this machine denies"} instead of prompting until then`;
  const out: DoctorCheck[] = [{ ok: "warn", label: `${what}. ${fixRun("claude-manager sleep off")}` }];
  const hooks = await checkSleepHooks(opts.rec ?? (await loadManifest()).policy);
  if (hooks) out.push(hooks);
  if (config.policy!.protect === "off") return hooks ? [hooks] : []; // nothing is denied: no prompt can be lost
  const { ok, version } = await claudeVersionAtLeast(MIN_DENY_INSTEAD_VERSION, opts.claudeVersion);
  if (ok === null) out.push({ ok: "warn", label: `could not read the Claude Code version; sleep mode needs ${MIN_DENY_INSTEAD_VERSION}+ for denyInsteadOfPrompting. ${CLAUDE_UPDATE_FIX}` });
  else if (!ok) {
    out.push({
      ok: "warn",
      label: `sleep mode needs Claude Code ${MIN_DENY_INSTEAD_VERSION}+ for denyInsteadOfPrompting (found ${version}); older versions may hang on prompts while you sleep. ${CLAUDE_UPDATE_FIX}`,
    });
  } else out.push({ ok: true, label: `Claude Code ${version} supports denyInsteadOfPrompting` });
  return out;
}
