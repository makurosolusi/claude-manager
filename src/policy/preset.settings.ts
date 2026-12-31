import type { Config } from "../config/config.store.ts";
import type { Manifest } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { type PolicySettingsRecord, policySettingsPath } from "../install/settings.lists.ts";
import { getKey, type Settings } from "../install/settings.merge.ts";
import { ACCEPT_ID, AUTO_ID, modeOf, MODE_KEY, SKIP_ID } from "./preset.builtin.ts";
import type { PresetFacts } from "./preset.facts.ts";
import type { ActivePreset, PermissionMode, PolicyConfig, Told } from "./policy.types.ts";

// Who owns `permissions.defaultMode` in the user settings: the preset that wrote it, until the owner changes it by hand.

/** The raw mode in the user settings file; undefined when unset. A broken file throws (409 in the caller's plan anyway). */
export async function userDefaultMode(): Promise<unknown> {
  const path = policySettingsPath("user");
  return getKey(parseSettings(await readText(path), path), MODE_KEY);
}

/** What an install says about the starting mode it set. */
export const SKIP_LINE = "Agents work without asking. Change it: claude-manager preset use auto";
export const FALLBACK_LINE = "Agents ask as little as this computer allows.";
export const startLine = (active: ActivePreset | undefined): string => (active?.id === SKIP_ID ? SKIP_LINE : FALLBACK_LINE);

/** The mode that asks least here: skip, else Auto (no mode written: Claude Code's own default), else Accept edits; null when an organization blocks all three. */
function leastAsking({ env: { blocked }, autoNote }: PresetFacts, told: Told): ActivePreset | null {
  if (!blocked.bypassPermissions) return { id: SKIP_ID, mode: "bypassPermissions", told };
  if (!autoNote && !blocked.auto) return { id: AUTO_ID };
  return blocked.acceptEdits ? null : { id: ACCEPT_ID, mode: "acceptEdits" };
}

/** Starts a policy nobody picked a mode for on the one that asks least. A mode already in the user settings stays the owner's, also after they delete it: presets without an active one count as picked. */
export async function startOnDefault(config: Config, facts: () => Promise<PresetFacts>, told: Told): Promise<Config> {
  const p = config.policy;
  if (p?.scope !== "user") return config;
  const presets = p.presets ?? { custom: [] };
  if ((await userDefaultMode()) !== undefined) return { ...config, policy: { ...p, presets } };
  const active = leastAsking(await facts(), told);
  return active ? { ...config, policy: { ...p, presets: { ...presets, active } } } : config;
}

/** An enabled policy whose starting mode the owner never chose, in any way; only such a one moves to the default. */
export function neverPicked(p: PolicyConfig): boolean {
  const { presets } = p;
  const unpicked = !presets || (presets.active?.id === AUTO_ID && !presets.active.mode);
  return unpicked && p.enabled && p.protect === "off" && !p.sleep?.restore && !Object.keys(p.overrides).length;
}

/** The owner saw the notice about the mode claude-manager set. */
export function clearTold(config: Config): Config {
  const p = config.policy;
  if (!p?.presets?.active?.told) return config;
  const { told: _seen, ...active } = p.presets.active;
  return { ...config, policy: { ...p, presets: { ...p.presets, active } } };
}

/** An agent's preset change that leaves skip permissions on leaves the notice too: only the owner ends it. */
export function keepTold(before: Config, next: Config): Config {
  const told = before.policy?.presets?.active?.told;
  const p = next.policy;
  if (!told || p?.presets?.active?.mode !== "bypassPermissions") return next;
  return { ...next, policy: { ...p, presets: { ...p.presets, active: { ...p.presets.active, told } } } };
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
