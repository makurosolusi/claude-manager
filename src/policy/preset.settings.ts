import type { Config } from "../config/config.store.ts";
import type { Manifest } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { type PolicySettingsRecord, policySettingsPath } from "../install/settings.lists.ts";
import { getKey, type Settings } from "../install/settings.merge.ts";
import { AUTO_ID, modeOf, MODE_KEY } from "./preset.builtin.ts";
import type { PermissionMode } from "./policy.types.ts";

// Who owns `permissions.defaultMode` in the user settings: the preset that wrote it, until the owner changes it by hand.

/** The raw mode in the user settings file; undefined when unset. A broken file throws (409 in the caller's plan anyway). */
export async function userDefaultMode(): Promise<unknown> {
  const path = policySettingsPath("user");
  return getKey(parseSettings(await readText(path), path), MODE_KEY);
}

/** A fresh install is on Auto, Claude Code's own default, so no mode is written; one the owner already set stays theirs. */
export async function startOnAuto(config: Config): Promise<Config> {
  if (config.policy?.scope !== "user" || (await userDefaultMode()) !== undefined) return config;
  return { ...config, policy: { ...config.policy, presets: { active: { id: AUTO_ID }, custom: [] } } };
}

/** Forgets the active preset when the owner set another mode by hand since, so no re-apply ever overwrites that choice. */
export async function yieldPreset(config: Config, manifest: Manifest): Promise<Config> {
  const p = config.policy;
  const active = p?.presets?.active;
  if (!p?.enabled || !active || p.scope !== "user") return config;
  let now: unknown;
  try {
    now = await userDefaultMode();
  } catch {
    return config; // a broken settings file is reported by the plan (409, "Fix <path> first")
  }
  const rec = manifest.policy?.keys[MODE_KEY];
  // Nothing recorded and nothing set = a reinstall: the choice in config.json is written again.
  const kept = rec ? now === rec.written : now === undefined || modeOf(now) === active.mode;
  if (kept) return config;
  const { active: _gone, ...presets } = p.presets!;
  return { ...config, policy: { ...p, presets } };
}

/** `prior` without a mode the owner changed since: a new pick then records the owner's value as the one to go back to. */
export function disownEditedMode(prior: PolicySettingsRecord | undefined, settings: Settings): PolicySettingsRecord | undefined {
  const rec = prior?.keys[MODE_KEY];
  if (!prior || !rec || getKey(settings, MODE_KEY) === rec.written) return prior;
  const { [MODE_KEY]: _theirs, ...keys } = prior.keys;
  return { ...prior, keys };
}

/** A 2.x policy's starting mode was the owner's choice: the migration stops managing it, and it stays in the settings. */
export function disownOldMode(config: Config, manifest: Manifest): Manifest {
  if (!config.policy || config.policy.protect !== undefined || !manifest.policy) return manifest;
  const { [MODE_KEY]: _theirs, ...keys } = manifest.policy.keys;
  return { ...manifest, policy: { ...manifest.policy, keys } };
}

/** The keys an active preset writes: the mode, in user scope only. */
export const presetKeys = (p: NonNullable<Config["policy"]>): Record<string, PermissionMode> =>
  p.scope === "user" && !p.sleep?.restore && p.presets?.active?.mode ? { [MODE_KEY]: p.presets.active.mode } : {};
