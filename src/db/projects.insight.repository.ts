import type { Database } from "bun:sqlite";
import { filterParams, FROM, KEY, WHERE, type Params, type StatsFilter } from "./stats.repository.ts";

/** Points in a project's spend sparkline: equal time slices of the window. */
export const SPARK_BUCKETS = 24;
/** An all-time sparkline covers at most this many days (the last 52 weeks), so its scan stays bounded. */
export const SPARK_MAX_DAYS = 364;
/** Agents named per project, most requests first. */
export const AGENTS_PER_PROJECT = 4;

const DAY_MS = 86_400_000;
const IN_LIST = `${KEY.project} IN (SELECT value FROM json_each($list))`;
// The main agent (`claude --agent X`) for main-thread requests, else the subagent's type; plain sessions name none.
const AGENT = "CASE WHEN r.agent_id IS NOT NULL THEN a.agent_type ELSE s.main_agent END";

/** Oldest request in the window, or null when it has none: the start of an all-time sparkline. */
export function firstRequestTs(db: Database, f: StatsFilter): string | null {
  return db.query<{ t: string | null }, Params>(`SELECT MIN(r.ts) AS t ${FROM} WHERE ${WHERE}`).get(filterParams(f))?.t ?? null;
}

/** Cost per project in SPARK_BUCKETS equal slices of `start..end` (oldest first), for `projects` only; one query for all of them. */
export function projectSparks(db: Database, f: StatsFilter, projects: readonly string[], start: string, end: string): Map<string, number[]> {
  const out = new Map(projects.map((p) => [p, new Array<number>(SPARK_BUCKETS).fill(0)]));
  const spanDays = Math.max(Date.parse(end) - Date.parse(start), 1) / DAY_MS;
  if (!projects.length) return out;
  const rows = db
    .query<{ project: string; b: number; cost: number }, Params>(
      `SELECT ${KEY.project} AS project, CAST((julianday(r.ts) - julianday($start)) * $n / $span AS INTEGER) AS b, COALESCE(SUM(r.cost_usd), 0) AS cost
      ${FROM} WHERE ${WHERE} AND r.ts >= $start AND ${IN_LIST} GROUP BY project, b`,
    )
    .all({ ...filterParams(f), start, n: SPARK_BUCKETS, span: spanDays, list: JSON.stringify(projects) });
  for (const r of rows) {
    const s = out.get(r.project);
    if (s) s[Math.min(Math.max(r.b, 0), SPARK_BUCKETS - 1)]! += r.cost;
  }
  return out;
}

/** Named agents that made requests in each of `projects`, most requests first, at most AGENTS_PER_PROJECT each; one query. */
export function projectAgents(db: Database, f: StatsFilter, projects: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>(projects.map((p) => [p, []]));
  if (!projects.length) return out;
  const rows = db
    .query<{ project: string; agent: string }, Params>(
      `SELECT ${KEY.project} AS project, ${AGENT} AS agent, COUNT(*) AS n ${FROM}
      WHERE ${WHERE} AND ${IN_LIST} AND ${AGENT} IS NOT NULL GROUP BY project, agent ORDER BY project, n DESC, agent`,
    )
    .all({ ...filterParams(f), list: JSON.stringify(projects) });
  for (const r of rows) {
    const list = out.get(r.project);
    if (list && list.length < AGENTS_PER_PROJECT) list.push(r.agent);
  }
  return out;
}

/** Cost per project in the window `f` (typically the previous one), for `projects` only; one query. Missing projects are 0. */
export function projectCosts(db: Database, f: StatsFilter, projects: readonly string[]): Map<string, number> {
  const out = new Map<string, number>(projects.map((p) => [p, 0]));
  if (!projects.length) return out;
  const rows = db
    .query<{ project: string; cost: number }, Params>(`SELECT ${KEY.project} AS project, COALESCE(SUM(r.cost_usd), 0) AS cost ${FROM} WHERE ${WHERE} AND ${IN_LIST} GROUP BY project`)
    .all({ ...filterParams(f), list: JSON.stringify(projects) });
  for (const r of rows) out.set(r.project, r.cost);
  return out;
}
