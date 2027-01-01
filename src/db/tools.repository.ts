import type { Database } from "bun:sqlite";

// Recorded tool calls for the Tools audit page. "Agent" is the helper's type for a helper's call, else the session's main agent.
const AGENT = "CASE WHEN c.agent_id IS NULL THEN COALESCE(s.main_agent, 'main') ELSE COALESCE(a.agent_type, 'helper') END";
const JOINS = "LEFT JOIN agents a ON a.id = c.agent_id LEFT JOIN sessions s ON s.id = c.session_id";

export interface UsageRow { name: string; agent: string; cwd: string | null; n: number; recent: number; lastAt: string }

/** Calls per tool, session and agent; `recent` counts those at or after `since`. Grouped before joining, so each call is read once. */
export function usageRows(db: Database, since: string): UsageRow[] {
  return db.query<UsageRow, [string]>(`SELECT c.name, ${AGENT} AS agent, s.project_cwd AS cwd, c.n, c.recent, c.lastAt FROM (
      SELECT name, session_id, agent_id, COUNT(*) AS n, SUM(ts >= ?) AS recent, MAX(ts) AS lastAt FROM tool_calls GROUP BY name, session_id, agent_id
    ) c ${JOINS}`).all(since);
}

/** When the first recorded call happened; null when nothing is recorded. */
export const firstCallAt = (db: Database): string | null => db.query<{ ts: string | null }, []>("SELECT MIN(ts) AS ts FROM tool_calls").get()!.ts;

/** Every tool name ever recorded, sorted. Seeks from one name to the next larger, so the cost follows the names, not the calls. */
export const usedNames = (db: Database): string[] => db.query<{ name: string }, []>(`WITH RECURSIVE used(name) AS (
    SELECT MIN(name) FROM tool_calls
    UNION ALL SELECT (SELECT MIN(t.name) FROM tool_calls t WHERE t.name > used.name) FROM used WHERE used.name IS NOT NULL
  ) SELECT name FROM used WHERE name IS NOT NULL`).all().map((r) => r.name);

export interface RecentRow { at: string; agent: string; cwd: string | null; session: string }

/** The newest calls of one tool. The index finds the time of the oldest one listed, so only the calls since then are read and named. */
export function recentRows(db: Database, name: string, limit: number): RecentRow[] {
  return db.query<RecentRow, { name: string; limit: number }>(`SELECT c.ts AS at, ${AGENT} AS agent, s.project_cwd AS cwd, c.session_id AS session
    FROM tool_calls c ${JOINS} WHERE c.name = $name AND c.ts >= COALESCE((SELECT t.ts FROM tool_calls t WHERE t.name = $name ORDER BY t.ts DESC LIMIT 1 OFFSET $limit - 1), '')
    ORDER BY c.ts DESC, c.tool_use_id DESC LIMIT $limit`).all({ name, limit });
}
