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

/** Every tool name ever recorded. */
export const usedNames = (db: Database): string[] => db.query<{ name: string }, []>("SELECT DISTINCT name FROM tool_calls").all().map((r) => r.name);

export interface RecentRow { at: string; agent: string; cwd: string | null; session: string }

export function recentRows(db: Database, name: string, limit: number): RecentRow[] {
  return db.query<RecentRow, [string, number]>(`SELECT c.ts AS at, ${AGENT} AS agent, s.project_cwd AS cwd, c.session_id AS session
    FROM tool_calls c ${JOINS} WHERE c.name = ? ORDER BY c.ts DESC, c.tool_use_id DESC LIMIT ?`).all(name, limit);
}
