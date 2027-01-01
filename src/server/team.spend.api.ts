import type { Database } from "bun:sqlite";
import { DEFAULT_DIVISION_ID, divisionAgentName } from "../config/config.divisions.ts";
import { type Config, loadConfigSync } from "../config/config.store.ts";
import { KEY, type Params } from "../db/spend.keys.ts";
import { spendFrom } from "../db/spend.source.ts";
import { allRoles, BUILTIN_AGENTS } from "../roles/roles.registry.ts";
import type { ApiModule } from "./api.routes.ts";
import { filter } from "./dashboard.params.ts";
import { errorResponse, fail, STATUS } from "./policy.api.ts";
import { isPrivacy } from "./privacy.state.ts";

// GET /api/usage/teams?since= : estimated spend per team (division), with each team's top agents. Read-only, dashboard only.

export const TEAM_SPEND_PATH = "/api/usage/teams";
/** (team, agent) groups read per answer; past it the answer says `truncated` (the cheapest groups are the ones left out). */
export const MAX_TEAM_GROUPS = 500;
/** Agents listed per team; the rest are counted in `more`. */
export const TEAM_TOP_AGENTS = 5;
/** Agent name shown in privacy mode for agents that are not claude-manager's own. */
export const OTHER_AGENT = "other";
const clean = (p: string) => p.replace(/\/+$/, "") || "/";

/** One agent's share of a team's spend. `manager` marks the team's own manager (its name is the manager's base role). */
export interface TeamSpendAgent { name: string; cost_usd: number; requests: number; manager?: boolean }
/** A team's spend: a division, or `id: null` for work outside any team's manager (plain sessions). */
export interface TeamSpend {
  id: string | null;
  name: string;
  /** Base role of the team's manager (its face); null outside teams. */
  manager: string | null;
  color: string | null;
  icon: string | null;
  cost_usd: number;
  requests: number;
  /** Requests whose model has no known rates (left out of cost_usd). */
  unpriced: number;
  agents: TeamSpendAgent[];
  /** Agents beyond `agents`. */
  more: number;
}
export interface TeamSpendResponse { items: TeamSpend[]; total_cost: number; truncated: boolean }

interface GroupRow { team: string; agent: string; requests: number; cost_usd: number; unpriced: number }

/** One grouped query: spend per (session main agent, request role), most expensive first. */
function groups(db: Database, since: string, projects: string | null, limit: number): GroupRow[] {
  return db.query<GroupRow, Params>(
    `SELECT COALESCE(s.main_agent, 'main') AS team, ${KEY.role} AS agent, SUM(r.requests) AS requests,
      COALESCE(SUM(r.cost_usd), 0) AS cost_usd, SUM(r.unpriced) AS unpriced
    ${spendFrom(db, { since })} AND ($projects IS NULL OR s.project_cwd IN (SELECT value FROM json_each($projects)))
    GROUP BY team, agent ORDER BY cost_usd DESC, requests DESC, team, agent LIMIT $limit`,
  ).all({ since, projects, limit });
}

type Team = Omit<TeamSpend, "agents" | "more"> & { agent: string | null; byAgent: Map<string, TeamSpendAgent> };

function teamsOf(config: Config): Team[] {
  const blank = () => ({ cost_usd: 0, requests: 0, unpriced: 0, byAgent: new Map<string, TeamSpendAgent>() });
  return [
    { id: DEFAULT_DIVISION_ID, name: "Default", manager: "manager", agent: divisionAgentName(DEFAULT_DIVISION_ID), color: null, icon: null, ...blank() },
    ...(config.divisions?.list ?? []).map((d) => ({ id: d.id, name: d.name, manager: d.manager, agent: divisionAgentName(d.id), color: d.color ?? null, icon: d.icon ?? null, ...blank() })),
    { id: null, name: "Outside teams", manager: null, agent: null, color: null, icon: null, ...blank() },
  ];
}

/** Folds the groups into teams: a session run by a division's manager agent belongs to that division, everything else is outside teams. */
export function teamSpend(rows: readonly GroupRow[], config: Config, privacy: boolean): TeamSpend[] {
  const teams = teamsOf(config);
  const outside = teams.at(-1)!;
  const byAgentFile = new Map(teams.filter((t) => t.agent).map((t) => [t.agent!, t]));
  const known = privacy ? new Set([...allRoles(config).map((r) => r.name), ...BUILTIN_AGENTS]) : null;
  for (const r of rows) {
    const team = byAgentFile.get(r.team) ?? outside;
    team.cost_usd += r.cost_usd; team.requests += r.requests; team.unpriced += r.unpriced;
    const own = team.agent !== null && r.agent === team.agent;
    if (!own && (r.agent === "main" || r.agent === "subagent")) continue; // unnamed work: counted in the team total only
    const name = own ? team.manager! : known && !known.has(r.agent) ? OTHER_AGENT : r.agent;
    const key = own ? "\0manager" : name;
    const a = team.byAgent.get(key) ?? { name, cost_usd: 0, requests: 0, ...(own ? { manager: true } : {}) };
    a.cost_usd += r.cost_usd; a.requests += r.requests;
    team.byAgent.set(key, a);
  }
  return teams
    .filter((t) => t.requests > 0)
    .sort((a, b) => b.cost_usd - a.cost_usd || b.requests - a.requests)
    .map(({ agent: _file, byAgent, ...t }) => {
      const agents = [...byAgent.values()].sort((a, b) => b.cost_usd - a.cost_usd || b.requests - a.requests);
      return { ...t, agents: agents.slice(0, TEAM_TOP_AGENTS), more: Math.max(0, agents.length - TEAM_TOP_AGENTS) };
    });
}

/** Spend per team since `since` (default 30 days), optionally for exact `project`s; privacy mode names only claude-manager's own agents. */
export function routeTeamSpend(db: Database, url: URL): Response {
  try {
    const f = filter(url);
    const rows = groups(db, f.since, f.projects?.length ? JSON.stringify(f.projects) : null, MAX_TEAM_GROUPS + 1);
    const items = teamSpend(rows.slice(0, MAX_TEAM_GROUPS), loadConfigSync(), isPrivacy());
    return Response.json({ items, total_cost: items.reduce((s, t) => s + t.cost_usd, 0), truncated: rows.length > MAX_TEAM_GROUPS } satisfies TeamSpendResponse);
  } catch (err) {
    return errorResponse(err, `GET ${TEAM_SPEND_PATH}`);
  }
}

export const teamSpendModule: ApiModule = {
  matches: (p) => clean(p) === TEAM_SPEND_PATH,
  isWrite: () => false,
  read: (db, url) => routeTeamSpend(db, url),
  write: async () => fail(STATUS.notFound, "Team spend is read-only."),
};
