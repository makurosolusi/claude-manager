import type { Database } from "bun:sqlite";
import type { Params } from "./stats.repository.ts";

/** Audit counts of one sleep window, by rule prefix (spec PLAN/09 §5). */
export interface SleepCounts { decisions: number; escalations: number; queued: number; continues: number }

// GLOB is case-sensitive and has no `_` wildcard, so rule ids match exactly as the hook writes them.
// decisions = what the manager's own session was allowed while the owner was away, plus the questions it answered itself.
const COUNTS_SQL = `SELECT
    COALESCE(SUM(rule GLOB 'asleep:role:*' OR rule = 'asleep:ask-user'), 0) AS decisions,
    COALESCE(SUM(rule GLOB 'to-manager:*'), 0) AS escalations,
    COALESCE(SUM(rule GLOB 'asleep:queued:*'), 0) AS queued,
    COALESCE(SUM(rule = 'sleep:continue'), 0) AS continues
  FROM policy_decisions WHERE ts >= $since AND ($until IS NULL OR ts < $until)`;

/**
 * One grouped query over `policy_decisions` with `since <= ts` (and `ts < until` when given): manager decisions
 * (`asleep:role:*`, `asleep:ask-user`), worker asks sent to the manager (`to-manager:*`), queued owner-only actions and Stop continuations.
 */
export function sleepCounts(db: Database, since: string, until: string | null = null): SleepCounts {
  return db.query<SleepCounts, Params>(COUNTS_SQL).get({ since, until })!;
}
