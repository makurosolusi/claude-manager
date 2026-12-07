import { CliError } from "../cli.error.ts";
import type { Config, RoleExtra, RoleOrigin, Tier } from "../config/config.store.ts";
import { MAX_DESCRIPTION, ROLE_COLORS, ROLE_EFFORTS } from "../config/config.roles.ts";
import { assertRoleName, BUILTIN_AGENTS } from "../roles/roles.registry.ts";
import { KNOWN_TOOLS, PRESET_ROLES } from "../roles/roles.presets.ts";
import { ROLE_EXTRA_KEYS } from "../roles/roles.render.ts";
import type { HiredInput } from "../roles/roles.service.ts";
import { sha256 } from "../storage/json.file.ts";
import { frontmatterMap, parseAgentFile } from "./agent.frontmatter.ts";

/**
 * Frontmatter keys a hire never copies: they run code or widen trust on the owner's machine without a review step
 * (owner decision D2). One list, so the answer to "which keys survive" changes in one place.
 */
export const DROPPED_KEYS = ["hooks", "mcpServers", "permissionMode", "initialPrompt"];

/** Tools that read the network, write files, run commands or reach an MCP server; flagged red in the preview. */
const HIGH_RISK_TOOLS = ["Bash", "Write", "Edit", "WebFetch"];
const TIER_BY_MODEL: [RegExp, Tier][] = [[/opus/i, "think"], [/sonnet/i, "work"], [/haiku/i, "basic"]];
const DEFAULT_TIER: Tier = "work";
const MAX_TURNS_LIMIT = 1000;
const SAFE_WORD = /^[\w.:/-]{1,100}$/;
const NAME_MAX = 40;
/** Keys the mapping reads itself; every other key is reported as dropped. */
export const MAPPED_KEYS = ["name", "description", "model", "tools", "disallowedTools", "color", "effort", ...ROLE_EXTRA_KEYS];

export interface HiredMapping extends HiredInput {
  /** Frontmatter keys left out, with the reason for a key that was present but unusable. */
  dropped: string[];
  /** Listed tools that are not known to Claude Code and were left out. */
  droppedTools: string[];
}

export interface ToolRisk { name: string; risk: "high" | "normal" }
export interface HirePreview {
  name: string;
  source: RoleOrigin["source"];
  ref: string;
  tier: Tier;
  description: string;
  /** Null = the upstream names no tools, so the copy gets every tool except Agent (shown red). */
  tools: ToolRisk[] | null;
  dropped: string[];
  droppedTools: string[];
  promptWords: number;
}

const isKnownTool = (t: string): boolean => KNOWN_TOOLS.includes(t.replace(/\(.*\)$/, "")) || t.startsWith("mcp__");
export const toolRisk = (name: string): ToolRisk => ({ name, risk: HIGH_RISK_TOOLS.includes(name) || name.startsWith("mcp__") ? "high" : "normal" });
const tierOf = (model: string | undefined): Tier => TIER_BY_MODEL.find(([re]) => model && re.test(model))?.[1] ?? DEFAULT_TIER;
const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

function mapExtra(raw: Record<string, string>, dropped: string[]): RoleExtra | undefined {
  const extra: RoleExtra = {};
  const bad = (key: string) => dropped.push(`${key} (unsupported value)`);
  for (const key of ROLE_EXTRA_KEYS) {
    const v = raw[key];
    if (!v) continue;
    if (key === "maxTurns") {
      const n = /^\d+$/.test(v) ? Number(v) : 0;
      if (n >= 1 && n <= MAX_TURNS_LIMIT) extra[key] = n;
      else bad(key);
    } else if (key === "skills") {
      const skills = list(v);
      if (skills.length && skills.every((s) => SAFE_WORD.test(s))) extra[key] = skills;
      else bad(key);
    } else if (SAFE_WORD.test(v)) extra[key] = v;
    else bad(key);
  }
  return Object.keys(extra).length ? extra : undefined;
}

/** Maps an upstream agent file to role fields; `dropped` and `droppedTools` tell the owner what did not come along. */
export function mapUpstream(text: string): HiredMapping {
  const { meta, body } = parseAgentFile(text);
  const raw = frontmatterMap(text);
  if (!meta.description) throw new CliError("description: the upstream agent has none (Claude uses it to pick the agent)");
  // ponytail: the line parser reads one-line values only; a YAML list under tools would silently become "all tools".
  for (const key of ["tools", "disallowedTools"]) {
    if (key in raw && !raw[key]) throw new CliError(`${key}: write it as one comma-separated line (YAML lists are not supported)`);
  }
  const dropped = Object.keys(raw).filter((k) => !MAPPED_KEYS.includes(k)).map((k) => (DROPPED_KEYS.includes(k) ? k : `${k} (unknown)`));
  const droppedTools: string[] = [];
  const known = (tools: string[] | undefined): string[] | undefined => {
    if (!tools) return undefined;
    droppedTools.push(...tools.filter((t) => !isKnownTool(t)));
    return [...new Set(tools.filter(isKnownTool))];
  };
  const tools = known(meta.tools);
  // An allowlist that lost every entry would turn into "all tools": refuse instead of widening the agent.
  if (meta.tools && !tools?.length) throw new CliError(`tools: none of the upstream tools is known to Claude Code (${meta.tools.join(", ")})`);
  const disallowedTools = known(meta.disallowedTools);
  const edits: HiredInput["edits"] = {};
  if (meta.color) {
    if (ROLE_COLORS.includes(meta.color)) edits.color = meta.color;
    else dropped.push("color (unsupported value)");
  }
  if (meta.disallowedTools && disallowedTools?.length) edits.disallowedTools = disallowedTools;
  if (raw.effort) {
    if (ROLE_EFFORTS.includes(raw.effort)) edits.effort = raw.effort;
    else dropped.push("effort (unsupported value)");
  }
  const extra = mapExtra(raw, dropped);
  // Upstream authors write long descriptions; the role limit must not turn a hire into an error.
  const long = meta.description.length > MAX_DESCRIPTION;
  if (long) dropped.push(`description (shortened to ${MAX_DESCRIPTION} characters)`);
  const description = long ? `${meta.description.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…` : meta.description;
  return {
    description, tier: tierOf(meta.model), tools, prompt: body || undefined, ...(extra ? { extra } : {}), edits,
    dropped, droppedTools,
  };
}

/** Role-name form of an upstream name: `plugin:agent` -> `plugin-agent`, lowercase, dashes, at most 40 characters. */
export function slugName(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, NAME_MAX).replace(/-+$/, "");
}

const taken = (config: Config, name: string): boolean =>
  PRESET_ROLES.some((r) => r.name === name) || Object.hasOwn(config.customRoles, name) || BUILTIN_AGENTS.some((b) => b.toLowerCase() === name);

/**
 * Local name for a hire. An explicit `asName` is used as given (invalid = 400, taken = 409). Otherwise the upstream name is
 * slugged and, when taken, suffixed -2, -3, ...; a ref that is already hired answers 409 with the name it has.
 */
export function hireName(config: Config, ref: string, upstreamName: string, asName?: string): string {
  const existing = Object.entries(config.customRoles).find(([, r]) => r.origin?.ref === ref);
  if (existing) throw new CliError(`"${ref}" is already hired as "${existing[0]}"`, 1, "conflict");
  if (asName !== undefined) {
    try {
      assertRoleName(asName);
    } catch (err) {
      throw new CliError(`name: ${(err as Error).message}`);
    }
    if (taken(config, asName)) throw new CliError(`name: "${asName}" is already used by another agent`, 1, "conflict");
    return asName;
  }
  const base = slugName(upstreamName);
  assertRoleName(base);
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const name = `${base.slice(0, NAME_MAX - suffix.length)}${suffix}`;
    if (!taken(config, name)) return name;
  }
}

/** The name an upstream file would carry on its own: `plugin:agent` -> `plugin-agent`; a file -> its frontmatter name or file name. */
export const upstreamName = (origin: Pick<RoleOrigin, "source" | "ref">, text: string): string =>
  origin.source === "file"
    ? parseAgentFile(text).meta.name ?? (origin.ref.split(/[\\/]/).pop() ?? origin.ref).replace(/\.md$/, "")
    : origin.ref;

/** What the owner confirms before a hire. `asName` is the owner's chosen name, if any. */
export function previewHire(config: Config, origin: Pick<RoleOrigin, "source" | "ref">, text: string, asName?: string): HirePreview {
  const mapped = mapUpstream(text);
  const name = hireName(config, origin.ref, upstreamName(origin, text), asName);
  return {
    name, source: origin.source, ref: origin.ref, tier: mapped.tier, description: mapped.description,
    tools: mapped.tools ? mapped.tools.map(toolRisk) : null,
    dropped: mapped.dropped, droppedTools: mapped.droppedTools, promptWords: (mapped.prompt ?? "").split(/\s+/).filter(Boolean).length,
  };
}

/** Provenance record for `text` as of now. */
export const originOf = (base: Pick<RoleOrigin, "source" | "ref" | "version">, text: string, now = new Date()): RoleOrigin =>
  ({ ...base, upstreamSha256: sha256(text), hiredAt: now.toISOString() });
