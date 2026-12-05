import { DEFAULT_DIVISION_ID, divisionAgentName } from "../config/config.divisions.ts";
import { loadConfig, type Config } from "../config/config.store.ts";
import { BUILTIN_AGENT_INFO } from "../roles/roles.builtins.ts";
import { defaultRoster } from "../divisions/divisions.service.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import type { Facts } from "./statusline.render.ts";

const DEFAULT_MANAGER = divisionAgentName(DEFAULT_DIVISION_ID);

/** Manager agents are named `manager` or `<id>-manager`; any other agent never reads the config. */
export const isManagerAgent = (name: unknown): name is string => typeof name === "string" && (name === DEFAULT_MANAGER || name.endsWith("-manager"));

/** The division a manager agent runs and its enabled agents, as the install renders them (install.divisions.ts); undefined for an unknown agent. */
export function teamOf(agent: string, config: Config): Facts["team"] {
  const enabled = resolveRoles(config).map((r) => r.name);
  const team = (roster: string[], manager: string) => roster.filter((n) => (enabled.includes(n) && n !== manager) || Object.hasOwn(BUILTIN_AGENT_INFO, n));
  if (agent === DEFAULT_MANAGER) return { division: "Default", agents: team(defaultRoster(config), DEFAULT_MANAGER) };
  const d = config.divisions?.list.find((x) => divisionAgentName(x.id) === agent);
  return d && { division: d.name, agents: team(d.roster, d.manager) };
}

/** The team of a manager session, or undefined for any other agent or an unreadable config (the line then shows the agent name only). */
export async function readTeam(agent: unknown): Promise<Facts["team"]> {
  if (!isManagerAgent(agent)) return undefined;
  try {
    return teamOf(agent, await loadConfig());
  } catch {
    return undefined; // unknown: the line falls back to the plain agent name, like every other fact
  }
}
