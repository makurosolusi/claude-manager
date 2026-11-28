import type { Database } from "bun:sqlite";

// Subagent requests are stored under the PARENT session's id (ingest.scanner reads <session>/subagents/*.jsonl with
// sessionId = the parent and agentId set), so grouping by session_id already includes a manager's subagents.
// Unpriced requests (cost_usd NULL) count as 0.

/** USD spent per session since `sinceIso` (inclusive); one grouped query on the `requests_session` index, every id present (0 when idle). */
export function spendBySessions(db: Database, sessionIds: string[], sinceIso: string): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(sessionIds.map((id) => [id, 0]));
  if (!sessionIds.length) return out;
  const rows = db
    .query<{ id: string; usd: number }, { ids: string; since: string }>(
      `SELECT session_id AS id, COALESCE(SUM(cost_usd), 0) AS usd FROM requests
      WHERE session_id IN (SELECT value FROM json_each($ids)) AND ts >= $since GROUP BY session_id`,
    )
    .all({ ids: JSON.stringify(sessionIds), since: sinceIso });
  for (const r of rows) out[r.id] = r.usd;
  return out;
}

/** USD spent by every request (all sessions, subagents included) since `sinceIso` (inclusive), via the `requests_ts` index. */
export function totalSpend(db: Database, sinceIso: string): number {
  return db.query<{ usd: number }, { since: string }>("SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM requests WHERE ts >= $since").get({ since: sinceIso })!.usd;
}
