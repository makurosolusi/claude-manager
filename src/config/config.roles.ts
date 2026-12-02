import { CliError } from "../cli.error.ts";
import { KNOWN_TOOLS, type Role } from "../roles/roles.presets.ts";
import { sha256 } from "../storage/json.file.ts";
import { parseBotRef } from "../web/bots/bots.catalog.ts";

/**
 * Owner overrides of a role's defaults (preset or custom). An absent key keeps the default; `null` on a tool list
 * means "no list" (tools: inherit all; disallowedTools: block nothing).
 */
export interface RoleOverride {
  description?: string;
  tools?: string[] | null;
  disallowedTools?: string[] | null;
  color?: string;
  prompt?: string;
  /** Claude Code `effort` frontmatter value. */
  effort?: string;
  /** Dashboard face, `bot:<id>:<colour>` (never rendered into the agent file). */
  icon?: string;
  /** sha256 of the default prompt this `prompt` override was written against; a different hash means the default changed since. Not an editable field. */
  basedOn?: string;
}
export type RoleOverrides = Record<string, RoleOverride>;
export type OverrideField = Exclude<keyof RoleOverride, "basedOn">;

export const OVERRIDE_FIELDS: OverrideField[] = ["description", "tools", "disallowedTools", "color", "prompt", "effort", "icon"];
/** Colors Claude Code accepts in a subagent's `color` frontmatter. */
export const ROLE_COLORS = ["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"];
/** Values Claude Code accepts in a subagent's `effort` frontmatter. */
export const ROLE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** Longest role description; a hire shortens a longer upstream one to this. */
export const MAX_DESCRIPTION = 1000;
const MAX_PROMPT = 20_000;
const MAX_TOOLS = 64;

const fail = (message: string): never => {
  throw new CliError(message, 1, "invalid");
};

/** Throws unless every tool is a known built-in (optionally with a `(rule)`) or an `mcp__*` name. */
export function assertTools(tools: string[]): void {
  for (const tool of tools) {
    const base = tool.replace(/\(.*\)$/, "");
    if (!KNOWN_TOOLS.includes(base) && !base.startsWith("mcp__")) {
      fail(`unknown tool "${tool}". Known: ${KNOWN_TOOLS.join(", ")} (or mcp__*)`);
    }
  }
}

export function parseDescription(value: unknown): string {
  if (value !== undefined && value !== null && typeof value !== "string") fail("description must be a string");
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) fail("description is required (Claude uses it to pick the agent)");
  if (text.length > MAX_DESCRIPTION) fail(`description is too long (max ${MAX_DESCRIPTION} characters)`);
  return text;
}

/** Tool list: null = no list; otherwise 1-64 known tools (`allowEmpty` turns [] into null, for blocked tools). */
export function parseToolList(value: unknown, field = "tools", allowEmpty = false): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.some((t) => typeof t !== "string")) return fail(`${field} must be null or an array of strings`);
  const tools = [...new Set((value as string[]).map((t) => t.trim()).filter(Boolean))];
  if (allowEmpty && tools.length === 0) return null;
  if (tools.length < 1 || tools.length > MAX_TOOLS) fail(`${field} must have 1-${MAX_TOOLS} entries (or null for all)`);
  assertTools(tools);
  return tools;
}

/** Prompt text; whitespace-only = undefined (use the default prompt). */
export function parsePrompt(value: unknown): string | undefined {
  if (typeof value !== "string") return fail("prompt must be a string");
  if (value.length > MAX_PROMPT) fail(`prompt is too long (max ${MAX_PROMPT} characters)`);
  return value.trim() ? value : undefined;
}

export function parseColor(value: unknown): string {
  if (typeof value !== "string" || !ROLE_COLORS.includes(value)) return fail(`color must be one of ${ROLE_COLORS.join(", ")}`);
  return value;
}

export function parseEffort(value: unknown): string {
  if (typeof value !== "string" || !ROLE_EFFORTS.includes(value)) return fail(`effort must be one of ${ROLE_EFFORTS.join(", ")}`);
  return value;
}

/** Dashboard face ref: `bot:<id>:<colour>` with a known bot and palette colour. */
export function parseIcon(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("bot:") || !parseBotRef(value)) return fail(`icon must be "bot:<id>:<colour>" with a known bot id and colour`);
  return value;
}

/** One validated override field value; `undefined` means "drop the field" (an empty prompt). */
export function parseOverrideField(field: OverrideField, value: unknown): RoleOverride[OverrideField] {
  switch (field) {
    case "description": return parseDescription(value);
    case "tools": return parseToolList(value);
    case "disallowedTools": return parseToolList(value, "disallowed_tools", true);
    case "color": return parseColor(value);
    case "prompt": return parsePrompt(value);
    case "effort": return parseEffort(value);
    case "icon": return parseIcon(value);
  }
}

/** Validates `roleOverrides` read from config.json; a bad hand edit is the server's own state (reason "server"). */
export function pickRoleOverrides(raw: unknown): { roleOverrides?: RoleOverrides } {
  if (raw === undefined) return {};
  const where = (path: string, err: unknown) => new CliError(`config.json roleOverrides${path}: ${(err as Error).message}`, 1, "server");
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw where("", new Error("must be an object"));
  const out: RoleOverrides = {};
  for (const [name, entry] of Object.entries(raw)) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw where(`.${name}`, new Error("must be an object"));
    const clean: RoleOverride = {};
    for (const [key, value] of Object.entries(entry)) {
      if (key === "basedOn") {
        if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw where(`.${name}.${key}`, new Error("must be a sha256 hex string"));
        Object.assign(clean, { basedOn: value });
        continue;
      }
      if (!OVERRIDE_FIELDS.includes(key as OverrideField)) throw where(`.${name}`, new Error(`unknown field "${key}"`));
      try {
        const parsed = parseOverrideField(key as OverrideField, value);
        if (parsed !== undefined) Object.assign(clean, { [key]: parsed });
      } catch (err) {
        throw where(`.${name}.${key}`, err);
      }
    }
    if (Object.keys(clean).length) Object.defineProperty(out, name, { value: clean, enumerable: true, writable: true, configurable: true });
  }
  return Object.keys(out).length ? { roleOverrides: out } : {};
}

/** The effective role: `role` (the default) with `override` applied. */
export function applyOverride(role: Role, override: RoleOverride | undefined): Role {
  if (!override) return role;
  const next: Role = { ...role };
  if (override.description !== undefined) next.description = override.description;
  if (override.color !== undefined) next.color = override.color;
  if (override.prompt !== undefined) next.prompt = override.prompt;
  if (override.effort !== undefined) next.effort = override.effort;
  if (override.icon !== undefined) next.icon = override.icon;
  if (override.tools !== undefined) next.tools = override.tools ?? undefined;
  if (override.disallowedTools !== undefined) next.disallowedTools = override.disallowedTools ?? undefined;
  return next;
}

/** Comparable form: absent = null, tool lists order-insensitive. */
const normal = (value: unknown): string => JSON.stringify(Array.isArray(value) ? [...value].sort() : value ?? null);

/** True when `value` is what `base` already has for `field` (so storing it would be a no-op override). */
export const isDefault = (base: Role, field: OverrideField, value: unknown): boolean => normal(base[field]) === normal(value);

const own = (map: RoleOverrides | undefined, name: string) => (map && Object.hasOwn(map, name) ? map[name] : undefined);

/**
 * Returns the next override map: `patch` fields set (dropped when equal to `base` or undefined), `reset` fields removed; undefined when empty.
 * `basedOn` follows the prompt override: set to the hash of `base.prompt` when the prompt is first saved or changes (or to `patch.basedOn`
 * when given, "Keep mine"), and removed with the prompt.
 */
export function nextOverrides(
  overrides: RoleOverrides | undefined, name: string, base: Role, patch: RoleOverride, reset: OverrideField[] = [],
): RoleOverrides | undefined {
  const entry: RoleOverride = { ...own(overrides, name) };
  const before = entry.prompt;
  for (const field of reset) delete entry[field];
  for (const field of OVERRIDE_FIELDS) {
    if (!Object.hasOwn(patch, field)) continue;
    const value = patch[field];
    if (value === undefined || isDefault(base, field, value)) delete entry[field];
    else Object.assign(entry, { [field]: value });
  }
  if (entry.prompt === undefined) delete entry.basedOn;
  else if (patch.basedOn !== undefined) entry.basedOn = patch.basedOn;
  else if (entry.basedOn === undefined || entry.prompt !== before) entry.basedOn = sha256(base.prompt);
  const next: RoleOverrides = { ...overrides };
  delete next[name];
  if (Object.keys(entry).length) Object.defineProperty(next, name, { value: entry, enumerable: true, writable: true, configurable: true });
  return Object.keys(next).length ? next : undefined;
}

/** Override fields set for `name`, in OVERRIDE_FIELDS order. */
export const customizedFields = (overrides: RoleOverrides | undefined, name: string): OverrideField[] => {
  const entry = own(overrides, name);
  return entry ? OVERRIDE_FIELDS.filter((f) => Object.hasOwn(entry, f)) : [];
};
