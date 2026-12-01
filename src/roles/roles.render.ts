import { TIER_ALIAS } from "../config/config.store.ts";
import { EDIT_RULE_PLACEHOLDER, ROSTER_PLACEHOLDER, type Role } from "./roles.presets.ts";

export const roleModel = (role: Role) => role.model ?? TIER_ALIAS[role.tier];

const EDIT_TOOLS = ["Edit", "Write"];
export const NO_EDIT_RULE = "You don't edit files; delegate changes to workers. Use Read/Grep/Bash to check things yourself (git status/log/diff, gh run view, test runs) instead of spawning a worker for a quick look. Don't look for workarounds such as asking a worker to paste code back so you can apply it.";
export const EDIT_RULE = "Write owner-intent documents yourself (prompts, specs, plans, briefs, decision notes, short README/CHANGELOG entries, small config files): you hold the context, and a handoff loses it. Production code, tests and large doc rewrites go to workers. Use Read/Grep/Bash to check things yourself (git status/log/diff, gh run view, test runs) instead of spawning a worker for a quick look. Don't look for workarounds such as asking a worker to paste code back so you can apply it.";

/** True when the effective tools include Edit or Write (allowlist, or inherit-all minus the blocked list). */
export const canEdit = (role: Pick<Role, "tools" | "disallowedTools">): boolean =>
  EDIT_TOOLS.some((t) => (role.tools ? role.tools.includes(t) : !role.disallowedTools?.includes(t)));

/** The `{{EDIT_RULE}}` sentence for this role's effective tools. */
export const editRule = (role: Role): string => (canEdit(role) ? EDIT_RULE : NO_EDIT_RULE);

function renderRoster(roles: Role[], self: Role): string {
  return roles
    .filter((r) => r.name !== self.name)
    .map((r) => `- **${r.name}** (model: ${roleModel(r)}): ${r.description}`)
    .join("\n");
}

/** Renders a Claude Code subagent file (.claude/agents/<name>.md). */
export function renderRole(role: Role, roster: Role[]): string {
  const lines = [
    "---",
    `name: ${role.name}`,
    // JSON strings are valid YAML double-quoted scalars, so colons/quotes stay safe.
    `description: ${JSON.stringify(role.description)}`,
    `model: ${roleModel(role)}`,
  ];
  if (role.tools) lines.push(`tools: ${role.tools.join(", ")}`);
  if (role.disallowedTools) lines.push(`disallowedTools: ${role.disallowedTools.join(", ")}`);
  if (role.color) lines.push(`color: ${role.color}`);
  lines.push("---", "");
  const prompt = role.prompt.replace(ROSTER_PLACEHOLDER, () => renderRoster(roster, role)).replace(EDIT_RULE_PLACEHOLDER, () => editRule(role));
  return `${lines.join("\n")}${prompt}\n`;
}
