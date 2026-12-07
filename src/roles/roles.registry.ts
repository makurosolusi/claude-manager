import { CliError } from "../cli.error.ts";
import { type Config, isTier } from "../config/config.store.ts";
import { BUILTIN_AGENT_INFO } from "./roles.builtins.ts";
import { applyOverride } from "../config/config.roles.ts";
import { PRESET_ROLES, type Role } from "./roles.presets.ts";

export { assertTools } from "../config/config.roles.ts";

/** Role names and skill folder names share this rule (a bundled skill folder is named like its agent). */
export const ROLE_NAME = /^[a-z][a-z0-9-]{0,39}$/;
/** Permission policy row names (PLAN/08 §2.2); a role with one of these names would collide with that row. */
const RESERVED_ROLE_NAMES = ["main", "unknown"];

/** Throws a 400 CliError unless `name` is a string role name; Object.prototype names and policy rows ("main", "unknown") are reserved. */
export function assertRoleName(name: unknown): asserts name is string {
  if (typeof name !== "string") throw new CliError("name is required");
  if (!ROLE_NAME.test(name)) {
    throw new CliError(`invalid role name "${name}": use lowercase letters, digits and dashes`);
  }
  if (Object.hasOwn(Object.prototype, name)) throw new CliError(`invalid role name "${name}": reserved`);
  if (RESERVED_ROLE_NAMES.includes(name)) throw new CliError(`invalid role name "${name}": reserved for the permission policy`);
}

/** `map[key]` only when `key` is an own property, so "__proto__"/"constructor" never resolve to Object.prototype. */
export const ownValue = <T>(map: Record<string, T>, key: string): T | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

/** Default blocked tools of a custom role without an allowlist; overridable per role (`roleOverrides.<name>.disallowedTools`). */
export const CUSTOM_DEFAULT_DISALLOWED = ["Agent"];

/** Claude Code's built-in subagents (docs verified 2026-11-27); listed read-only on the Agents page. */
export const BUILTIN_AGENTS = Object.keys(BUILTIN_AGENT_INFO);

export type RoleEntry = Role & { disabled: boolean };

/** Presets + custom roles as defined, before `roleOverrides` and `roleModels`: the values a reset returns to. */
export function defaultRoles(config: Config): Role[] {
  const custom: Role[] = Object.entries(config.customRoles).map(([name, r]) => ({
    name,
    tier: r.tier,
    description: r.description,
    tools: r.tools,
    disallowedTools: r.tools ? undefined : [...CUSTOM_DEFAULT_DISALLOWED],
    prompt: r.prompt ?? `You are the ${name} specialist. ${r.description}`,
    source: "custom",
    ...(r.extra ? { extra: r.extra } : {}),
  }));
  // A custom role stored under a preset's name (made before that preset shipped) wins: its row and settings stay as they were.
  return [...PRESET_ROLES.filter((p) => !Object.hasOwn(config.customRoles, p.name)), ...custom];
}

/** True for a preset role; false for a custom role, also one that took a preset's name. */
export const isPresetRole = (config: Config, name: string): boolean =>
  PRESET_ROLES.some((r) => r.name === name) && !Object.hasOwn(config.customRoles, name);

export const defaultRole = (config: Config, name: string): Role | undefined => defaultRoles(config).find((r) => r.name === name);

/** Presets + custom roles with config overrides applied; disabled roles are included and flagged. */
export function allRoles(config: Config): RoleEntry[] {
  return defaultRoles(config).map((preset) => {
    const role = applyOverride(preset, ownValue(config.roleOverrides ?? {}, preset.name));
    const override = ownValue(config.roleModels, role.name);
    const disabled = config.disabledRoles.includes(role.name);
    if (!override) return { ...role, disabled };
    return isTier(override) ? { ...role, tier: override, disabled } : { ...role, model: override, disabled };
  });
}

/** Presets + custom roles with config overrides applied; disabled roles excluded. */
export function resolveRoles(config: Config): Role[] {
  return allRoles(config)
    .filter((role) => !role.disabled)
    .map(({ disabled: _disabled, ...role }) => role);
}

export function findRole(config: Config, name: string): Role {
  const role = resolveRoles(config).find((r) => r.name === name);
  if (!role) throw new CliError(`role "${name}" not found. Run "claude-manager roles".`);
  return role;
}
