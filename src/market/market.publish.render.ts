import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { allRoles, BUILTIN_AGENTS, isPresetRole } from "../roles/roles.registry.ts";
import { renderRole } from "../roles/roles.render.ts";
import { KEBAB } from "./contract/contract.check.ts";
import { bundlesOwnSkill, collectSkillFiles, type PublishFile } from "./market.publish.files.ts";

// A local agent as the market receives it: agent.md (the file Claude Code runs here, with the owner's overrides) plus
// the listing. Field mapping: name -> slug and frontmatter `name`; description -> description and listing summary;
// tier -> `model` alias (a pinned model id stays local); tools, disallowedTools, color, effort and extra keys as rendered;
// the dashboard face `bot:<id>:<colour>` -> a "bot" listing icon. Only the owner's own custom agents qualify in v1.

export interface Listing {
  title: string;
  summary: string;
  category: string;
  tags: string[];
  license: string;
  iconKind?: "bot";
  iconRef?: string;
}

/** What the owner may set on the listing; everything else comes from the agent. */
export interface ListingInput { slug?: string; title?: string; summary?: string; category?: string; tags?: string[]; license?: string }

export interface AgentDraft {
  local: string;
  slug: string;
  agentMd: string;
  listing: Listing;
  tools: string[];
  tier: string;
  /** The agent's own Agent Skill folder (sorted); empty when it bundles none. */
  files: PublishFile[];
  /** Skill-folder files left out (`.DS_Store`, `Thumbs.db`); shown in the dry run. */
  ignored: string[];
}

export const DEFAULT_CATEGORY = "general";
export const DEFAULT_LICENSE = "MIT";
/** agent-market listing limits (publish.api.ts). */
const TITLE_MAX = 80;
const SUMMARY_MAX = 280;
const SLUG_MAX = 64;

/** "code-reviewer" -> "Code reviewer". */
export const titleOf = (name: string): string => {
  const words = name.replace(/[-_]+/g, " ").trim();
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, TITLE_MAX);
};

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Why `name` cannot be published, or null for the owner's own custom agent. */
export function notIncludedReason(config: Config, name: string): string | null {
  if (BUILTIN_AGENTS.includes(name)) return "built-in Claude Code agent";
  if (!Object.hasOwn(config.customRoles, name)) return isPresetRole(config, name) ? "preset agent" : "not in the pool";
  const origin = config.customRoles[name]!.origin;
  if (origin) return `hired from ${origin.source === "market" ? "a market" : origin.source}; publishing other authors' agents is not supported yet`;
  return null;
}

/** Renders the local agent `name` for upload; a preset, built-in or hired agent is refused. */
export function renderAgentDraft(config: Config, name: string, input: ListingInput = {}): AgentDraft {
  const reason = notIncludedReason(config, name);
  if (reason) throw new CliError(`${name}: cannot publish a ${reason}`, 1, "invalid", "not-publishable");
  const role = allRoles(config).find((r) => r.name === name)!;
  const slug = input.slug ?? name;
  if (slug.length > SLUG_MAX || !KEBAB.test(slug)) throw new CliError(`slug: "${slug.slice(0, 80)}" must be kebab-case, at most ${SLUG_MAX} characters`);
  // The market copy runs on someone else's tier: the alias, never a model id pinned here.
  const bundled = bundlesOwnSkill(role.extra?.skills, name);
  // The skill folder is installed under the slug, so the agent's own entry in `skills` follows it.
  const extra = bundled ? { ...role.extra, skills: (role.extra!.skills as string[]).map((s) => (s === name ? slug : s)) } : role.extra;
  const agentMd = renderRole({ ...role, name: slug, model: undefined, icon: undefined, extra }, [], { care: false });
  const [, iconId, iconColor] = role.icon?.split(":") ?? [];
  const listing: Listing = {
    title: input.title ?? titleOf(slug), summary: input.summary ?? cut(role.description, SUMMARY_MAX),
    category: input.category ?? DEFAULT_CATEGORY, tags: input.tags ?? [], license: input.license ?? DEFAULT_LICENSE,
    ...(role.icon?.startsWith("bot:") && iconId && iconColor ? { iconKind: "bot" as const, iconRef: `${iconId}:${iconColor}` } : {}),
  };
  const ignored: string[] = [];
  const files = bundled ? collectSkillFiles(name, slug, ignored) : [];
  return { local: name, slug, agentMd, listing, tools: role.tools ?? [], tier: role.tier, files, ignored };
}
