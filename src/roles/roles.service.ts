import { CliError, type ErrorReason } from "../cli.error.ts";
import { type Config, isTier, type RoleExtra, type RoleOrigin, type Tier, TIER_ALIAS, TIERS } from "../config/config.store.ts";
import type { Manifest } from "../install/install.manifest.ts";
import {
  nextOverrides, OVERRIDE_FIELDS, type OverrideField, parseDescription, parseOverrideField, parsePrompt, parseToolList, type RoleOverride,
} from "../config/config.roles.ts";
import type { AgentInput, AgentPatch, ModelChoice, ResetField } from "../server/agents.types.ts";
import { dropFromRosters } from "../divisions/divisions.service.ts";
import { sha256 } from "../storage/json.file.ts";
import { latestTierIds } from "../models/models.catalog.ts";
import { ALIAS_VALUES, LATEST_MODEL, MODEL_ID_MAX, MODEL_ID_RE } from "./model.ids.ts";
import { PRESET_ROLES } from "./roles.presets.ts";
import { assertRoleName, BUILTIN_AGENTS, defaultRole, isPresetRole, ownValue, ROLE_NAME } from "./roles.registry.ts";

/** Pure config transforms shared by the CLI and the dashboard API: each returns the next Config or throws a CliError with a reason. */

/** Tier stored for a custom role created with a pinned model (the pin wins at render time). */
const PINNED_CUSTOM_TIER: Tier = "work";
const INPUT_KEYS = ["name", "description", "model", "tools", "prompt", "icon", "skills"];
const PATCH_KEYS = ["description", "model", "tools", "skills", "disallowed_tools", "color", "prompt", "effort", "icon", "based_on", "enabled", "reset"];
/** API name of each override field. */
export const API_FIELD: Record<OverrideField, ResetField> = {
  description: "description", tools: "tools", disallowedTools: "disallowed_tools", color: "color", prompt: "prompt", effort: "effort", icon: "icon",
};
export const RESET_FIELDS: ResetField[] = [...OVERRIDE_FIELDS.map((f) => API_FIELD[f]), "model"];
/** Fields a custom role stores in `customRoles` itself (edited in place, no default to reset to). */
const CUSTOM_OWN: OverrideField[] = ["description", "tools", "prompt"];

const fail = (message: string, reason: ErrorReason = "invalid"): never => {
  throw new CliError(message, 1, reason);
};

const isPreset = isPresetRole;
const isCustom = (config: Config, name: string) => Object.hasOwn(config.customRoles, name);

function assertKnownKeys(body: object, allowed: string[]): void {
  for (const key of Object.keys(body)) if (!allowed.includes(key)) fail(`unknown field "${key}"`);
}

function mainAgentOf(manifest: Manifest, name: string) {
  return Object.values(manifest.installs).find((i) => i.mainAgent === name);
}

function assertNotMain(manifest: Manifest, name: string): void {
  const main = mainAgentOf(manifest, name);
  if (main) fail(`"${name}" is the main agent at ${main.settingsPath}; re-install without --main-agent first`, "conflict");
}

/** Custom role tools: null = all tools except the default blocked ones. */
const parseTools = (value: unknown): string[] | undefined => parseToolList(value) ?? undefined;

/** Skills a custom agent preloads: null or an empty list = none; each name follows the skill folder rule. */
function parseSkills(value: unknown): string[] | undefined {
  if (value === null) return undefined;
  if (!Array.isArray(value) || value.some((s) => typeof s !== "string")) return fail("skills must be null or an array of skill names");
  const skills = [...new Set((value as string[]).map((s) => s.trim()).filter(Boolean))];
  const bad = skills.find((s) => !ROLE_NAME.test(s));
  if (bad !== undefined) fail(`invalid skill name "${bad}": use lowercase letters, digits and dashes (at most 40 characters, starting with a letter)`);
  return skills.length ? skills : undefined;
}

function parseReset(value: unknown): ResetField[] {
  if (value === true) return RESET_FIELDS;
  if (!Array.isArray(value) || !value.length || value.some((f) => !RESET_FIELDS.includes(f))) {
    fail(`reset must be true or a list of: ${RESET_FIELDS.join(", ")}`);
  }
  return value as ResetField[];
}

function parseChoice(choice: unknown): ModelChoice {
  const c = (choice ?? {}) as Record<string, unknown>;
  const keys = Object.keys(c);
  if (typeof choice !== "object" || keys.length !== 1) return fail("model must be one of {tier}, {pin} or {default}");
  if ("default" in c && c.default === true) return { default: true };
  if ("tier" in c && typeof c.tier === "string") {
    if (!isTier(c.tier)) fail(`unknown tier "${c.tier}": use ${TIERS.join(", ")}`);
    return { tier: c.tier as Tier };
  }
  if ("pin" in c && typeof c.pin === "string") {
    if (!MODEL_ID_RE.test(c.pin)) fail(`invalid tier or model "${c.pin}"`);
    return { pin: c.pin };
  }
  return fail("model must be one of {tier}, {pin} or {default}");
}

function assertRoleExists(config: Config, name: string): void {
  if (!isPreset(config, name) && !isCustom(config, name)) fail(`role "${name}" not found. Run "claude-manager roles".`, "not_found");
}

/** Throws unless `name` is a valid role name no preset, custom role or Claude Code built-in uses. */
export function assertNewRoleName(config: Config, name: unknown): asserts name is string {
  assertRoleName(name);
  if (isPreset(config, name) || isCustom(config, name)) fail(`role "${name}" already exists`, "conflict");
  if (BUILTIN_AGENTS.some((b) => b.toLowerCase() === name.toLowerCase())) fail(`"${name}" is a Claude Code built-in agent name`, "conflict");
}

/** Creates a custom role; conflicts with presets, customs and Claude Code built-ins. */
export function addRole(config: Config, input: AgentInput): Config {
  assertKnownKeys(input, INPUT_KEYS);
  assertNewRoleName(config, input.name);
  const choice = parseChoice(input.model);
  if ("default" in choice) fail("model must be one of {tier} or {pin}");
  const next = structuredClone(config);
  next.customRoles[input.name] = {
    tier: "tier" in choice ? choice.tier : PINNED_CUSTOM_TIER,
    description: parseDescription(input.description),
    tools: parseTools(input.tools),
    prompt: input.prompt === undefined ? undefined : parsePrompt(input.prompt),
  };
  const skills = input.skills === undefined ? undefined : parseSkills(input.skills);
  if (skills) next.customRoles[input.name]!.extra = { skills };
  if ("pin" in choice) next.roleModels[input.name] = choice.pin;
  if (input.icon !== undefined) {
    // The face has no slot in customRoles: like a hired role's color, it is an owner override.
    const overrides = nextOverrides(next.roleOverrides, input.name, defaultRole(next, input.name)!, { icon: parseOverrideField("icon", input.icon) as string });
    if (overrides) next.roleOverrides = overrides;
  }
  return next;
}

/** An upstream agent file mapped to role fields (built by agents.hire.ts). */
export interface HiredInput {
  description: string;
  tier: Tier;
  tools?: string[];
  prompt?: string;
  extra?: RoleExtra;
  /** Stored as owner overrides: these fields have no slot in `customRoles`. Absent = unset. */
  edits: { color?: string; effort?: string; disallowedTools?: string[] };
}

function setHired(config: Config, name: string, input: HiredInput, origin: RoleOrigin): Config {
  const next = structuredClone(config);
  next.customRoles[name] = {
    tier: input.tier, description: parseDescription(input.description), tools: input.tools,
    prompt: input.prompt === undefined ? undefined : parsePrompt(input.prompt), origin, extra: input.extra,
  };
  const { color, effort, disallowedTools } = input.edits;
  const overrides = nextOverrides(next.roleOverrides, name, defaultRole(next, name)!, { color, effort, disallowedTools });
  if (overrides) next.roleOverrides = overrides;
  else delete next.roleOverrides;
  return next;
}

/** Creates a custom role from a hired upstream agent, with its provenance. */
export function addHiredRole(config: Config, name: string, input: HiredInput, origin: RoleOrigin): Config {
  assertNewRoleName(config, name);
  return setHired(config, name, input, origin);
}

/** Replaces a hired role's mapped fields from its upstream ("take upstream"); a model pin the owner set stays. */
export function replaceHiredRole(config: Config, name: string, input: HiredInput, origin: RoleOrigin): Config {
  if (!ownValue(config.customRoles, name)?.origin) fail(`"${name}" was not hired`, "not_found");
  return setHired(config, name, input, origin);
}

/** Fires a hired or custom role: config entry, model pin, overrides and division roster entries go; the re-install removes its agent file. Presets answer 409. */
export const fireRole = (config: Config, name: string, manifest: Manifest): Config => removeRole(config, name, manifest);

/** Routes a role to a tier, pins a model, or removes the override ({default}). */
export function setRoleModel(config: Config, name: string, choice: ModelChoice): Config {
  assertRoleExists(config, name);
  const parsed = parseChoice(choice);
  const next = structuredClone(config);
  const presetTier = isPreset(config, name) ? PRESET_ROLES.find((r) => r.name === name)?.tier : undefined;
  // A preset routed to its own default tier is no override: drop it, like any other value equal to the default.
  if ("default" in parsed || ("tier" in parsed && parsed.tier === presetTier)) delete next.roleModels[name];
  else next.roleModels[name] = "tier" in parsed ? parsed.tier : parsed.pin;
  return next;
}

/** Disables a preset (it stays listed); the main agent can't be disabled. */
function disablePreset(config: Config, name: string, manifest: Manifest): Config {
  assertNotMain(manifest, name);
  const next = structuredClone(config);
  if (!next.disabledRoles.includes(name)) next.disabledRoles.push(name);
  delete next.roleModels[name];
  return next;
}

export function enableRole(config: Config, name: string): Config {
  if (!config.disabledRoles.includes(name)) fail(`role "${name}" is not disabled`);
  return { ...structuredClone(config), disabledRoles: config.disabledRoles.filter((r) => r !== name) };
}

/**
 * Applies `reset` (true = every field) then the field edits as `roleOverrides`: an override equal to the default is dropped.
 * Custom roles keep description/tools/prompt in `customRoles` (edited in place, nothing to reset); only their
 * disallowed_tools and color are overrides.
 */
function applyOverrides(config: Config, name: string, patch: AgentPatch): Config {
  const custom = !isPreset(config, name);
  const reset = "reset" in patch ? parseReset(patch.reset) : [];
  const explicit = patch.reset !== true;
  if (custom && explicit && reset.some((f) => f === "model" || CUSTOM_OWN.some((o) => API_FIELD[o] === f))) {
    fail("custom agents only reset disallowed_tools, color, effort and icon; edit description, tools, prompt and model instead");
  }
  const next = structuredClone(config);
  if (!custom && reset.includes("model")) delete next.roleModels[name];
  const fields = custom ? OVERRIDE_FIELDS.filter((f) => !CUSTOM_OWN.includes(f)) : OVERRIDE_FIELDS;
  const edits: RoleOverride = {};
  for (const field of fields) {
    const key = API_FIELD[field];
    if (Object.hasOwn(patch, key)) Object.assign(edits, { [field]: parseOverrideField(field, (patch as Record<string, unknown>)[key]) });
  }
  const resetFields = fields.filter((f) => reset.includes(API_FIELD[f]));
  const base = defaultRole(next, name)!;
  if (patch.based_on !== undefined) {
    if (patch.based_on !== true) fail("based_on must be true (keep the prompt override against the current default)");
    if (!custom) edits.basedOn = sha256(base.prompt);
  }
  const overrides = nextOverrides(next.roleOverrides, name, base, edits, resetFields);
  if (overrides) next.roleOverrides = overrides;
  else delete next.roleOverrides;
  return next;
}

/** Edits a role: every field is overridable (see applyOverrides); presets also take enabled, customs never do. */
export function updateRole(config: Config, name: string, patch: AgentPatch, manifest?: Manifest): Config {
  assertKnownKeys(patch, PATCH_KEYS);
  assertRoleExists(config, name);
  if (!isPreset(config, name) && "enabled" in patch) fail("custom agents have no enabled state; delete it instead");
  let next = structuredClone(config);
  if ("enabled" in patch) {
    if (typeof patch.enabled !== "boolean") fail("enabled must be true or false");
    const disabled = next.disabledRoles.includes(name);
    if (patch.enabled && disabled) next = enableRole(next, name);
    else if (!patch.enabled && !disabled) next = disablePreset(next, name, manifest ?? { version: 1, installs: {} });
  }
  if (patch.model !== undefined) {
    const choice = parseChoice(patch.model);
    const custom = ownValue(next.customRoles, name);
    if (custom && "default" in choice) fail("default model is only for preset agents");
    if (custom && "tier" in choice) {
      custom.tier = choice.tier;
      delete next.roleModels[name]; // a stale pin would shadow the new tier
    } else next = setRoleModel(next, name, choice);
  }
  const custom = ownValue(next.customRoles, name);
  if (custom) {
    if ("description" in patch) custom.description = parseDescription(patch.description);
    if ("tools" in patch) custom.tools = parseTools(patch.tools);
    if ("prompt" in patch) custom.prompt = parsePrompt(patch.prompt);
    if ("skills" in patch) {
      const { skills: _old, ...rest } = custom.extra ?? {};
      const skills = parseSkills(patch.skills);
      custom.extra = skills ? { ...rest, skills } : rest;
      if (!Object.keys(custom.extra).length) delete custom.extra;
    }
  } else if ("skills" in patch) fail("only custom agents preload skills");
  return applyOverrides(next, name, patch);
}

/** API delete: custom roles are removed; presets answer 409 (disable them instead). */
export function removeRole(config: Config, name: string, manifest: Manifest): Config {
  assertRoleExists(config, name);
  assertNotMain(manifest, name);
  if (isPreset(config, name)) fail(`presets can't be deleted; disable it with PATCH {"enabled":false}`, "conflict");
  const next = dropFromRosters(structuredClone(config), name); // a fired agent must not stay on any division roster
  delete next.customRoles[name];
  delete next.roleModels[name];
  const overrides = nextOverrides(next.roleOverrides, name, defaultRole(config, name)!, {}, OVERRIDE_FIELDS);
  if (overrides) next.roleOverrides = overrides;
  else delete next.roleOverrides;
  // The preset of that name takes the row over: it must not inherit what the owner allowed the custom role.
  if (PRESET_ROLES.some((r) => r.name === name)) delete next.policy?.overrides?.[name];
  return next;
}

/** CLI `roles rm`: deletes a custom role, or disables a preset. */
export function disableRole(config: Config, name: string, manifest: Manifest): Config {
  assertNotMain(manifest, name);
  if (isCustom(config, name)) return removeRole(config, name, manifest);
  if (isPreset(config, name) && !config.disabledRoles.includes(name)) return disablePreset(config, name, manifest);
  return fail(`role "${name}" not found`, "not_found");
}

/**
 * Points a tier at a full model ID, which pins it; `latest` makes it follow the newest model of its family again (auto).
 * Rejects aliases (opus, sonnet, ...) and ids over 128 characters.
 */
export function setTierModel(config: Config, name: string, model: string): Config {
  if (!isTier(name)) fail(`unknown tier "${name}": use ${TIERS.join(", ")}`);
  const tier = name as Tier;
  const next = structuredClone(config);
  if (model.trim() === LATEST_MODEL) {
    const newest = latestTierIds()[TIER_ALIAS[tier]];
    next.tiers[tier] = newest;
    next.tiersAuto = { ...next.tiersAuto, [tier]: newest };
    const pinned = next.tiersPinned?.filter((t) => t !== tier) ?? [];
    if (pinned.length) next.tiersPinned = pinned;
    else delete next.tiersPinned;
    return next;
  }
  if (!MODEL_ID_RE.test(model) || model.length > MODEL_ID_MAX) fail(`invalid model id "${model.slice(0, MODEL_ID_MAX)}"`);
  if (ALIAS_VALUES.includes(model.toLowerCase())) fail(`model must be a full model ID, not the alias "${model}"`);
  next.tiers[tier] = model;
  // Recorded so a pick equal to a past default is not mistaken for an id an older version saved by itself.
  next.tiersPinned = TIERS.filter((t) => t === tier || next.tiersPinned?.includes(t));
  if (next.tiersAuto) {
    delete next.tiersAuto[tier];
    if (Object.keys(next.tiersAuto).length === 0) delete next.tiersAuto;
  }
  return next;
}
