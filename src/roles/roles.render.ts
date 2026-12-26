import { TIER_ALIAS } from "../config/config.store.ts";
import { CENTRAL_AGENT } from "../managers/manager.kind.ts";
import { careBlock } from "./roles.care.ts";
import {
  EDIT_RULE_PLACEHOLDER, EVIDENCE_LINE, EVIDENCE_LINE_NO_BASH, REPORT_DETAIL_PLACEHOLDER, RM_RULE, ROSTER_PLACEHOLDER, SCRIPT_RULE, WORKER_RULES, WORKER_RULES_PLACEHOLDER, type Role,
} from "./roles.presets.ts";

/** Extra frontmatter keys a hired role may carry; anything else in `extra` (hand-edited config) is not rendered. */
export const ROLE_EXTRA_KEYS = ["maxTurns", "skills", "memory", "isolation"];

export const roleModel = (role: Role) => role.model ?? TIER_ALIAS[role.tier];

const EDIT_TOOLS = ["Edit", "Write"];
export const NO_EDIT_RULE = "You don't edit files; delegate changes to workers. Use Read/Grep/Bash to check things yourself (git status/log/diff, gh run view, test runs) instead of spawning a worker for a quick look. Don't look for workarounds such as asking a worker to paste code back so you can apply it.";
export const EDIT_RULE = "Write owner-intent documents yourself (prompts, specs, plans, briefs, decision notes, short README/CHANGELOG entries, small config files): you hold the context, and a handoff loses it. Production code, tests and large doc rewrites go to workers. Use Read/Grep/Bash to check things yourself (git status/log/diff, gh run view, test runs) instead of spawning a worker for a quick look. Don't look for workarounds such as asking a worker to paste code back so you can apply it.";

/** True when the effective tools include Edit or Write (allowlist, or inherit-all minus the blocked list). */
export const canEdit = (role: Pick<Role, "tools" | "disallowedTools">): boolean =>
  EDIT_TOOLS.some((t) => (role.tools ? role.tools.includes(t) : !role.disallowedTools?.includes(t)));

/** The `{{EDIT_RULE}}` sentence for this role's effective tools. */
export const editRule = (role: Role): string => (canEdit(role) ? EDIT_RULE : NO_EDIT_RULE);

/** True when the effective tools include Bash (allowlist, or inherit-all minus the blocked list). */
export const canRun = (role: Pick<Role, "tools" | "disallowedTools">): boolean =>
  role.tools ? role.tools.includes("Bash") : !role.disallowedTools?.includes("Bash");

/** `WORKER_RULES` for this role: without Bash, the script and rm rules and the "commands you ran" wording are dropped. `care` (the "Check yourself" section, may be "") goes before `## Report`. */
export function workerRules(role: Role, care = careBlock(role)): string {
  const rules = WORKER_RULES.replace(REPORT_DETAIL_PLACEHOLDER, () => reportDetail(role))
    .replace("\n\n## Report\n", (heading) => (care ? `\n\n${care}${heading}` : heading));
  if (canRun(role)) return rules;
  return rules.replace(`- ${SCRIPT_RULE}\n- ${RM_RULE}\n`, "").replace(EVIDENCE_LINE, () => EVIDENCE_LINE_NO_BASH);
}

/** The `{{REPORT_DETAIL}}` clause: roles that can't write files put details in the reply instead of a file. */
export const reportDetail = (role: Role): string =>
  canEdit(role)
    ? "write long details to a file and give its path."
    : 'put longer details after the summary under a "Details" heading (at most ~60 lines); don\'t create report files.';

/** The manager's `## Team` section; the heading carries the worker count so the manager reports it exactly. Central is never a worker. */
function renderRoster(roles: Role[], self: Role): string {
  const workers = roles.filter((r) => r.name !== self.name && r.name !== CENTRAL_AGENT);
  const list = workers.map((r) => `- **${r.name}** (model: ${roleModel(r)}): ${r.description}`).join("\n");
  return `## Team (${workers.length} ${workers.length === 1 ? "worker" : "workers"})\nWhen you tell the owner about the team, list each worker on its own line.\n${list}`;
}

/** Renders a Claude Code subagent file (.claude/agents/<name>.md). `care: false` for a copy that leaves this machine or can be imported again: the receiver's app adds its own section. */
export function renderRole(role: Role, roster: Role[], opts: { care?: boolean } = {}): string {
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
  if (role.effort) lines.push(`effort: ${role.effort}`);
  for (const [key, value] of Object.entries(role.extra ?? {})) {
    // Claude Code documents `skills` as a YAML block list (code.claude.com/docs/en/sub-agents, "Preload skills").
    if (key === "skills" && Array.isArray(value)) {
      if (value.length) lines.push("skills:", ...value.map((s) => `  - ${String(s).replace(/[\r\n]+/g, " ")}`));
    } else if (ROLE_EXTRA_KEYS.includes(key)) lines.push(`${key}: ${String(Array.isArray(value) ? value.join(", ") : value).replace(/[\r\n]+/g, " ")}`);
  }
  lines.push("---", "");
  const care = opts.care === false ? "" : careBlock(role);
  const prompt = role.prompt
    .replace(WORKER_RULES_PLACEHOLDER, () => workerRules(role, care))
    .replace(ROSTER_PLACEHOLDER, () => renderRoster(roster, role)).replace(EDIT_RULE_PLACEHOLDER, () => editRule(role));
  // A custom or hired prompt without the worker rules gets the section after the owner's own text.
  const tail = care && !role.prompt.includes(WORKER_RULES_PLACEHOLDER) ? `\n\n${care}` : "";
  return `${lines.join("\n")}${prompt}${tail}\n`;
}
