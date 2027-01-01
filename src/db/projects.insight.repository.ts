import type { Database } from "bun:sqlite";
import { bySlice, cutsOf, spendFrom, spendGroups } from "./spend.source.ts";
import { byText, entry, filterParams, KEY, type Params, type StatsFilter } from "./stats.repository.ts";

/** Points in a project's spend sparkline: equal time slices of the window. */
export const SPARK_BUCKETS = 24;
/** An all-time sparkline covers at most this many days (the last 52 weeks), so its scan stays bounded. */
export const SPARK_MAX_DAYS = 364;
/** Agents named per project, most requests first. */
export const AGENTS_PER_PROJECT = 4;

const DAY_MS = 86_400_000;
/** A slice's start is looked for from this long before it, so rounding in SQLite's day numbers never steps over it. */
const EARLY_MS = 1000;
// `groups` below: the groups of a window that holds all of `f`, when the caller has read them already.

/** Oldest request in the window, or null when it has none: the start of an all-time sparkline. */
export function firstRequestTs(db: Database, f: StatsFilter, groups = spendGroups(db, f)): string | null {
  let first: string | null = null;
  bySlice(db, groups, [{ at: f.since, label: 0 }], f.until, (_g, _label, sums) => {
    if (first === null || sums.first_ts < first) first = sums.first_ts;
  });
  return first;
}

/** Cost per project in SPARK_BUCKETS equal slices of `start..end` (oldest first), for `projects` only. */
export function projectSparks(db: Database, f: StatsFilter, projects: readonly string[], start: string, end: string, groups?: ReturnType<typeof spendGroups>): Map<string, number[]> {
  const out = new Map(projects.map((p) => [p, new Array<number>(SPARK_BUCKETS).fill(0)]));
  if (!projects.length) return out;
  const spanMs = Math.max(Date.parse(end) - Date.parse(start), 1);
  const label = `MIN(MAX(CAST((julianday(r.ts) - julianday($start)) * $n / $span AS INTEGER), 0), $n - 1)`;
  const from = { since: f.since > start ? f.since : start, until: f.until };
  const next = (bucket: number) => new Date(Date.parse(start) + ((bucket + 1) * spanMs) / SPARK_BUCKETS - EARLY_MS).toISOString();
  const cuts = cutsOf(db, from, label, { start, n: SPARK_BUCKETS, span: spanMs / DAY_MS }, -1, next);
  const mine = (groups ?? spendGroups(db, f)).filter((g) => out.has(g.project));
  bySlice(db, mine, cuts, f.until, (g, bucket, sums) => { out.get(g.project)![bucket]! += sums.cost_usd ?? 0; });
  return out;
}

/** Named agents that made requests in each of `projects`, most requests first, at most AGENTS_PER_PROJECT each. */
export function projectAgents(db: Database, f: StatsFilter, projects: readonly string[], groups?: ReturnType<typeof spendGroups>): Map<string, string[]> {
  const counts = new Map(projects.map((p) => [p, new Map<string, number>()]));
  if (projects.length) {
    for (const { project, agent, requests } of groups ?? spendGroups(db, f)) {
      const agents = counts.get(project);
      if (agents && agent !== null) agents.set(agent, entry(agents, agent, () => 0) + requests);
    }
  }
  return new Map([...counts].map(([project, agents]) => [
    project,
    [...agents].sort(([a, n], [b, m]) => m - n || byText(a, b)).slice(0, AGENTS_PER_PROJECT).map(([agent]) => agent),
  ]));
}

/** Cost per project in the window `f` (typically the previous one), for `projects` only; one query. Missing projects are 0. */
export function projectCosts(db: Database, f: StatsFilter, projects: readonly string[]): Map<string, number> {
  const out = new Map<string, number>(projects.map((p) => [p, 0]));
  if (!projects.length) return out;
  // A project's cost needs no helpers, so the chats alone are added up; a role filter does ask who made the requests.
  const source = f.role != null ? spendFrom(db, f) : spendFrom(db, f, ["r.session_id"], "NULL AS agent_id, SUM(r.cost_usd) AS cost_usd");
  const rows = db
    .query<{ project: string; cost: number }, Params>(`SELECT ${KEY.project} AS project, COALESCE(SUM(r.cost_usd), 0) AS cost ${source}
      AND ${KEY.project} IN (SELECT value FROM json_each($list)) GROUP BY project`)
    .all({ ...filterParams(f), list: JSON.stringify(projects) });
  for (const r of rows) out.set(r.project, r.cost);
  return out;
}
