import type { Database } from "bun:sqlite";
import { getTask, listHistory, listTasks, runsOf, subtasksOf } from "../tasks/tasks.store.ts";
import { OPEN_STATUSES, TASKS_PAGE_MAX, type Task, type TaskHistory, type TaskRun } from "../tasks/tasks.types.ts";
import { roleStats, STATS_WINDOW_MS } from "../workers/workers.stats.ts";
import { buildJourney, fallbackSteps } from "./journey.build.ts";
import { JOURNEYS_OPEN_MAX, JOURNEYS_SCAN_MAX, type Journey, type RoleTime } from "./journey.types.ts";

// The host side of the journey card: reads tasks.db for one manager's owner requests and builds a Journey for each (no model tokens).

/** Measured run times are reused this long. */
export const TIMES_CACHE_MS = 10 * 60_000;
/** Steps taken from one request. */
const STEPS_MAX = 20;
/** Outcomes that say how long a run really took (a stopped or failed run says nothing). */
const TIMED_OUTCOMES = ["verified", "unverified", "partial"];

const cache = new WeakMap<Database, { at: number; times: Map<string, RoleTime> }>();

/** Median and p90 of finished runs per role over the last 14 days: one query, cached TIMES_CACHE_MS per database. */
export function roleTimes(db: Database, now: number): Map<string, RoleTime> {
  const hit = cache.get(db);
  if (hit && now - hit.at < TIMES_CACHE_MS) return hit.times;
  const rows = db.query<{ role: string; ms: number }, (string | number)[]>(
    `SELECT role, ended_at - started_at AS ms FROM task_runs WHERE ended_at IS NOT NULL AND ended_at > started_at AND ended_at > ? AND outcome IN (${TIMED_OUTCOMES.map(() => "?").join(",")})`,
  ).all(now - STATS_WINDOW_MS, ...TIMED_OUTCOMES);
  const byRole = new Map<string, number[]>();
  for (const r of rows) byRole.set(r.role, [...(byRole.get(r.role) ?? []), r.ms]);
  const times = new Map(roleStats(byRole).map((s): [string, RoleTime] => [s.role, { runs: s.runs, medianMs: s.medianMs, p90Ms: s.p90Ms }]));
  cache.set(db, { at: now, times });
  return times;
}

/**
 * The manager's open owner requests (filed from the owner's own words, source "owner"), newest first, up to JOURNEYS_SCAN_MAX:
 * the caller drops the ones whose work is already finished, so a stale request left open does not take a slot.
 */
function requestsOf(db: Database, managerId: string): { shown: Task[]; all: Task[] } {
  const ids = (sql: string, ...binds: (string | number)[]) => db.query<{ id: number }, (string | number)[]>(sql).all(...binds).map((r) => r.id);
  const open = ids(`SELECT id FROM tasks WHERE manager_id = ? AND kind = 'request' AND source = 'owner' AND status IN (${OPEN_STATUSES.map(() => "?").join(",")}) ORDER BY id DESC LIMIT ?`, managerId, ...OPEN_STATUSES, JOURNEYS_SCAN_MAX);
  const get = (id: number) => getTask(db, id)!;
  const all = ids("SELECT id FROM tasks WHERE manager_id = ? AND kind = 'request' ORDER BY id", managerId).map(get);
  return { shown: open.map(get), all };
}

/**
 * The journeys of one manager's live owner requests (≤ JOURNEYS_OPEN_MAX): a request whose steps are all done, or that is closed,
 * is left out; `approvals` = its pending approvals ("waits on you: <tool>").
 */
export function buildJourneys(db: Database, managerId: string, now: number, approvals: string[]): Journey[] {
  const { shown, all } = requestsOf(db, managerId);
  if (!shown.length) return [];
  const times = roleTimes(db, now);
  const loose = listTasks(db, { managerId, docs: "hide", limit: TASKS_PAGE_MAX }).items;
  return shown.map((request) => {
    const subs = subtasksOf(db, request.id);
    const steps = (subs.length ? subs : fallbackSteps(request, all, loose)).slice(0, STEPS_MAX);
    const runs = new Map<number, TaskRun[]>();
    const history = new Map<number, TaskHistory[]>();
    for (const t of [request, ...steps]) {
      runs.set(t.id, runsOf(db, t.id));
      history.set(t.id, listHistory(db, t.id).items);
    }
    return buildJourney({ now, request, steps, runs, history, approvals, times });
  }).filter((j) => j.state !== "done").slice(0, JOURNEYS_OPEN_MAX);
}
