import type { Database } from "bun:sqlite";
import type { Params } from "./stats.repository.ts";

/** Audit counts of one sleep window, by rule prefix (spec PLAN/09 §5). */
export interface SleepCounts { decisions: number; escalations: number; queued: number; continues: number }

// GLOB is case-sensitive and has no `_` wildcard, so rule ids match exactly as the hook writes them.
const COUNTS_SQL = `SELECT
    COALESCE(SUM(rule GLOB 'escalated:*'), 0) AS escalations,
    COALESCE(SUM(rule GLOB 'asleep:queued:*'), 0) AS queued,
    COALESCE(SUM(rule = 'sleep:continue'), 0) AS continues,
    COUNT(*) AS total
  FROM policy_decisions WHERE ts >= $since AND ($until IS NULL OR ts < $until)`;

/**
 * One grouped query over `policy_decisions` with `since <= ts` (and `ts < until` when given): escalations, queued
 * owner-only actions, Stop continuations, and every other row in the window as `decisions`.
 */
export function sleepCounts(db: Database, since: string, until: string | null = null): SleepCounts {
  const r = db
    .query<{ escalations: number; queued: number; continues: number; total: number }, Params>(COUNTS_SQL)
    .get({ since, until })!;
  return { decisions: r.total - r.escalations - r.queued - r.continues, escalations: r.escalations, queued: r.queued, continues: r.continues };
}
