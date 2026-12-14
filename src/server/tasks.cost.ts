import type { Database } from "bun:sqlite";
import type { TaskPage } from "../tasks/tasks.types.ts";

// A task's dollar cost on the board: the usage database prices every request a worker made (requests.cost_usd); tasks.db
// knows which workers ran the task. Joined here, in the dashboard server, which holds the usage database.

type AgentCost = { agentId: string; usd: number | null; unpriced: number };

/** One query for every agent id of the page (no per-task query); an id with no ingested request is absent. */
function agentCosts(db: Database, ids: readonly string[]): Map<string, AgentCost> {
  const rows = db.query<AgentCost, string[]>(`SELECT agent_id AS agentId, SUM(cost_usd) AS usd, SUM(cost_usd IS NULL) AS unpriced
    FROM requests WHERE agent_id IN (${ids.map(() => "?").join(",")}) GROUP BY agent_id`).all(...ids);
  return new Map(rows.map((r) => [r.agentId, r]));
}

/**
 * The page with `costUsd` per task in place of `agentIds`: the sum over its runs' requests, or null when a run has no agent id,
 * no ingested request yet, or an unpriced model (never a made-up 0). Tasks without runs get null too, and so does a task whose
 * worker also ran another task: the host sends it no agent ids, as the worker's requests cannot be split between the tasks.
 */
export function withTaskCost(db: Database, page: TaskPage): TaskPage {
  const ids = [...new Set(page.items.flatMap((t) => t.agentIds ?? []))];
  const costs = ids.length ? agentCosts(db, ids) : new Map<string, AgentCost>();
  const items = page.items.map(({ agentIds, ...t }) => {
    const runIds = agentIds ?? [];
    // A run without an agent id is not in the list: then the sum would miss it. A resumed worker is one agent in two runs: count it once.
    const known = [...new Set(runIds)].map((id) => costs.get(id));
    const priced = runIds.length > 0 && runIds.length === t.runs && known.every((c) => c && c.unpriced === 0 && c.usd != null);
    return { ...t, costUsd: priced ? known.reduce((n, c) => n + c!.usd!, 0) : null };
  });
  return { ...page, items };
}
