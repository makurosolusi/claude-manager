import type { Database } from "bun:sqlite";
import type { AgentUseRow } from "../server/agents.types.ts";
import { KEY, type Params } from "./spend.keys.ts";
import { REROUTED_COUNT, spendFrom } from "./spend.source.ts";

/** Usage of one named role (agent) over a window. */
export interface AgentUsageRow {
  role: string;
  requests: number;
  cost_usd: number;
  /** Requests whose model has no known rates (excluded from cost_usd). */
  unpriced: number;
  last_ts: string;
  rerouted: number;
}

// Role keys that are not a named agent: plain main session and subagent without a type. Dropped in SQL so callers never see them.
const UNNAMED_ROLES = "('main', 'subagent')";

/** Agent × session pairs with a request since `since`, newest first, one grouped query; `names` (privacy mode) keeps only those agents. */
export function agentUse(db: Database, since: string, limit: number, names: readonly string[] | null = null): AgentUseRow[] {
  return db
    .query<AgentUseRow, Params>(
      `SELECT ${KEY.role} AS agent, r.session_id AS session_id, s.title AS title, s.project_cwd AS project_cwd, s.main_agent AS main_agent,
        COUNT(DISTINCT COALESCE(r.agent_id, r.session_id)) AS runs, MAX(r.last_ts) AS last_ts
      ${spendFrom(db, { since })} GROUP BY agent, r.session_id
      HAVING agent NOT IN ${UNNAMED_ROLES} AND ($names IS NULL OR agent IN (SELECT value FROM json_each($names)))
      ORDER BY last_ts DESC, agent, r.session_id LIMIT $limit`,
    )
    .all({ since, limit, names: names && JSON.stringify(names) });
}

/** Per-role request count, cost, last use and rerouted count since `since` (ISO), one grouped query; `main`/`subagent` are excluded. */
export function agentUsage(db: Database, since: string): AgentUsageRow[] {
  return db
    .query<AgentUsageRow, Params>(
      `SELECT ${KEY.role} AS role, SUM(r.requests) AS requests, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
        SUM(r.unpriced) AS unpriced, MAX(r.last_ts) AS last_ts, ${REROUTED_COUNT}
      ${spendFrom(db, { since })} GROUP BY role HAVING role NOT IN ${UNNAMED_ROLES} ORDER BY role`,
    )
    .all({ since });
}
