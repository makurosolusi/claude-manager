import type { Database } from "bun:sqlite";
import type { TrackLine } from "../verify/verify.types.ts";
import { shownProjects } from "./tasks.store.ts";
import { BOUNCE_WHY, type RoleStats, type RunOutcome, type TaskAnalytics, type TaskCost } from "./tasks.types.ts";

// Time, tokens, bounces and per-role results (plan §13; a bounce is a status history row with why = BOUNCE_WHY, §18.4).

/** Most tasks one analytics call returns. */
export const ANALYTICS_TASKS_MAX = 100;

/**
 * Per task updated since `since` (newest first, ≤ ANALYTICS_TASKS_MAX): runs, work minutes (summed run time, an open run counts to
 * `now`), wall minutes (started to done or now), tokens and bounces. Per role and model, over runs ended since `since`: verified,
 * failed (failed or stalled), bounced (runs whose launch was a bounce), success %, average tokens and minutes.
 * `visible` leaves hidden projects out of both.
 */
export function taskAnalytics(db: Database, since: number, now: number, project?: string, visible?: boolean): TaskAnalytics {
  const shown = visible ? shownProjects(db) : null;
  return { since, tasks: costRows(db, since, now, project ?? null, shown), roles: roleRows(db, since, shown) };
}

function costRows(db: Database, since: number, now: number, project: string | null, shown: string | null): TaskCost[] {
  return db.query<TaskCost, { now: number; since: number; project: string | null; shown: string | null; bounce: string }>(`
    SELECT t.id, t.title, t.status, t.est_min AS estMin, COUNT(r.run_key) AS runs,
      SUM(COALESCE(r.ended_at, $now) - r.started_at) / 60000 AS workMin,
      (COALESCE(t.done_at, $now) - t.started_at) / 60000 AS wallMin, SUM(r.tokens) AS tokens, COALESCE(MAX(b.n), 0) AS bounces
    FROM tasks t LEFT JOIN task_runs r ON r.task_id = t.id
    LEFT JOIN (SELECT task_id, COUNT(*) AS n FROM task_history WHERE kind = 'status' AND why = $bounce AND at >= $since GROUP BY task_id) b ON b.task_id = t.id
    WHERE t.updated_at >= $since AND ($project IS NULL OR t.project = $project)
      AND ($shown IS NULL OR t.project IN (SELECT value FROM json_each($shown)))
    GROUP BY t.id ORDER BY t.updated_at DESC, t.id DESC LIMIT ${ANALYTICS_TASKS_MAX}`).all({ now, since, project, shown, bounce: BOUNCE_WHY });
}

function roleRows(db: Database, since: number, shown: string | null): RoleStats[] {
  return db.query<RoleStats, { since: number; shown: string | null; bounce: string }>(`
    SELECT r.role, r.model, COUNT(*) AS runs, SUM(r.outcome = 'verified') AS verified, SUM(r.outcome IN ('failed','stalled')) AS failed,
      SUM(b.ref IS NOT NULL) AS bounced, ROUND(100.0 * SUM(r.outcome = 'verified') / COUNT(*), 1) AS successPct,
      AVG(r.tokens) AS avgTokens, AVG(r.ended_at - r.started_at) / 60000 AS avgMin
    FROM task_runs r
    LEFT JOIN (SELECT DISTINCT task_id, ref FROM task_history WHERE kind = 'status' AND why = $bounce) b ON b.task_id = r.task_id AND b.ref = r.run_key
    WHERE r.ended_at >= $since AND ($shown IS NULL OR r.task_id IN (SELECT id FROM tasks WHERE project IN (SELECT value FROM json_each($shown))))
    GROUP BY r.role, r.model ORDER BY runs DESC, r.role`).all({ since, shown, bounce: BOUNCE_WHY });
}

/** How often task `id` bounced over its whole history (the count `costRows` reports per task). */
export function taskBounces(db: Database, id: number): number {
  return db.query<{ n: number }, [number, string]>("SELECT COUNT(*) AS n FROM task_history WHERE task_id = ? AND kind = 'status' AND why = ?").get(id, BOUNCE_WHY)!.n;
}

/** A run's track-record outcome (§18.9, TrackLine): verified → ok; failed, stalled or a bounced launch → wrong; anything else → null (no line). */
export function trackOutcome(outcome: RunOutcome | null, bounced: boolean): TrackLine["outcome"] | null {
  if (bounced || outcome === "failed" || outcome === "stalled") return "wrong";
  return outcome === "verified" ? "ok" : null;
}
