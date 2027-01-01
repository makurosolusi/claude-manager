import type { Database } from "bun:sqlite";

// Subagent requests are stored under the PARENT session's id (ingest.scanner reads <session>/subagents/*.jsonl with
// sessionId = the parent and agentId set), so grouping by session_id already includes a manager's subagents.
// Unpriced requests (cost_usd NULL) count as 0.

/** Days a deleted session's spend is kept: past the rolling week, whatever the time zone. */
export const SPEND_KEEP_DAYS = 9;
const DAY_MS = 86_400_000;

/**
 * SQL: what every recorded request cost (NULL = unpriced), with those of sessions deleted from this database (`forgotten_spend`). A
 * restored chat is read again from its transcript, so a request that is back in `requests` is not taken twice.
 */
export const SPEND_SQL = `(SELECT r.session_id, r.ts, r.cost_usd, NULL AS project_cwd FROM requests r
  UNION ALL SELECT f.session_id, f.ts, f.cost_usd, f.project_cwd FROM forgotten_spend f WHERE NOT EXISTS (SELECT 1 FROM requests q WHERE q.message_id = f.message_id))`;

/** Call inside the delete's transaction, before the rows go: keeps what `ids` spent lately, and drops what is too old to matter. */
export function keepSpend(db: Database, ids: readonly string[], now: Date): void {
  const cut = new Date(now.getTime() - SPEND_KEEP_DAYS * DAY_MS).toISOString();
  db.query("DELETE FROM forgotten_spend WHERE ts < ?").run(cut);
  db.query(`INSERT OR IGNORE INTO forgotten_spend (message_id, session_id, ts, cost_usd, project_cwd)
    SELECT r.message_id, r.session_id, r.ts, r.cost_usd, s.project_cwd FROM requests r LEFT JOIN sessions s ON s.id = r.session_id
    WHERE r.session_id IN (SELECT value FROM json_each(?)) AND r.ts >= ? AND r.cost_usd IS NOT NULL`).run(JSON.stringify(ids), cut);
}

/**
 * USD spent per session since `sinceIso` (inclusive), of a session in `until` only up to that time (inclusive); one grouped query on the
 * session indexes, every id present (0 when idle).
 */
export function spendBySessions(db: Database, sessionIds: string[], sinceIso: string, until: Readonly<Record<string, string>> = {}): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(sessionIds.map((id) => [id, 0]));
  if (!sessionIds.length) return out;
  // One seek per id and table: joining SPEND_SQL's union reads every request ever recorded.
  const rows = db
    .query<{ id: string; usd: number }, { ids: string; since: string; until: string }>(
      `SELECT i.value AS id,
        (SELECT COALESCE(SUM(r.cost_usd), 0) FROM requests r WHERE r.session_id = i.value AND r.ts >= $since AND (u.value IS NULL OR r.ts <= u.value))
        + (SELECT COALESCE(SUM(f.cost_usd), 0) FROM forgotten_spend f WHERE f.session_id = i.value AND f.ts >= $since AND (u.value IS NULL OR f.ts <= u.value)
          AND NOT EXISTS (SELECT 1 FROM requests q WHERE q.message_id = f.message_id)) AS usd
      FROM json_each($ids) i LEFT JOIN json_each($until) u ON u.key = i.value`,
    )
    .all({ ids: JSON.stringify(sessionIds), since: sinceIso, until: JSON.stringify(until) });
  for (const r of rows) out[r.id] = r.usd;
  return out;
}
