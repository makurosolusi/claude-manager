import { CliError } from "../cli.error.ts";
import { divisionAgentName, type Division } from "../config/config.divisions.ts";
import type { Config } from "../config/config.store.ts";
import { BUILTIN_AGENT_INFO } from "../roles/roles.builtins.ts";
import type { Role } from "../roles/roles.presets.ts";
import { renderRole } from "../roles/roles.render.ts";

/** One agent file the install writes for a division. */
export interface DivisionFile {
  name: string;
  content: string;
}

const isAgentTool = (t: string) => t === "Agent" || t.startsWith("Agent(");

/** A built-in subagent as a roster entry (the manager's `## Team` shows its description and model). */
export const builtinRole = (name: string): Role | undefined => {
  const info = BUILTIN_AGENT_INFO[name];
  return info && { name, tier: "work", model: info.model, description: info.description, prompt: "", source: "preset" };
};

function divisionSection(d: Division, roster: Role[]): string {
  const lines = [`## Division: ${d.name}`, ...(d.purpose ? [`Purpose: ${d.purpose}`] : []), "You run only this division. Spawn only the agents on your team; do not look for others."];
  if (d.rules) lines.push("", "### Division rules", d.rules);
  if (roster.some((r) => d.labels?.[r.name] === "red")) {
    lines.push(
      "", "### Red-team scope",
      d.scope
        ? `${d.scope}\nQuote this scope verbatim in every brief to a red agent; red agents refuse work without it.`
        : "No owner-approved written scope is set for this division. Give red agents no work; tell the owner a scope is needed (set one with `claude-manager divisions edit <id> --scope <text>`).",
    );
  }
  return lines.join("\n");
}

/** `<id>-manager.md` of one division: the base manager with `Agent(<roster>)` as its spawn allowlist and a roster-only `## Team` (S1: Claude Code enforces it and hides other agents). */
export function renderDivisionManager(d: Division, roles: Role[]): DivisionFile {
  const base = roles.find((r) => r.name === d.manager);
  if (!base?.tools?.some(isAgentTool)) throw new CliError(`division "${d.id}": manager "${d.manager}" is not an enabled role with the Agent tool; fix it with "claude-manager divisions"`);
  // Disabled or fired names stay in the config but are not rendered.
  const roster = d.roster.map((n) => roles.find((r) => r.name === n && r.name !== base.name) ?? builtinRole(n)).filter((r): r is Role => r !== undefined);
  const tools = base.tools.flatMap((t) => (!isAgentTool(t) ? [t] : roster.length ? [`Agent(${roster.map((r) => r.name).join(", ")})`] : []));
  const name = divisionAgentName(d.id);
  const role: Role = { ...base, name, description: `Manager of the ${d.name} division. ${d.purpose}`.trim(), tools, prompt: `${base.prompt}\n\n${divisionSection(d, roster)}` };
  // A manager leads: an own base prompt with an empty roster shows no sign of it to careBlock.
  return { name, content: renderRole(role, roster, { care: false }) };
}

/** Division manager files for every explicit division; none without a `divisions` key (the Default stays `manager.md`). */
export const divisionFiles = (config: Config, roles: Role[]): DivisionFile[] => (config.divisions?.list ?? []).map((d) => renderDivisionManager(d, roles));
