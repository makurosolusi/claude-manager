import type { Database } from "bun:sqlite";
import { filterParams, KEY, NAMES, REROUTED_SQL, type Params, type StatsFilter } from "./spend.keys.ts";

// The one source for sums over the recorded requests. A hundred thousand requests are only a few thousand groups of chat, helper,
// model and asked-for model: they are added up per group over the requests_sums index, and only then get their names.

const GROUP = ["r.session_id", "r.agent_id", "r.model", "r.requested_model"];
const SUMS = `COUNT(*) AS requests, SUM(r.input) AS input, SUM(r.cache_5m + r.cache_1h) AS cache_write, SUM(r.cache_read) AS cache_read,
  SUM(r.output) AS output, SUM(r.cost_usd) AS cost_usd, SUM(r.cost_usd IS NULL) AS unpriced, MIN(r.ts) AS first_ts, MAX(r.ts) AS last_ts`;
/** Up to this many requests in the window it is quicker to look each one up by time than to read the whole index. */
const FEW = 5000;
/** Sorts after every timestamp: the end of an open window. */
export const OPEN_END = "~";
const BEFORE_END = `r.ts < COALESCE($until, '${OPEN_END}')`;

/** Groups of the requests `where` picks, as a subquery to alias `r`. Sessions are picked with `r.session_id IN (…)`. */
export const groupsOf = (where: string) => `(SELECT ${GROUP}, ${SUMS} FROM requests r WHERE ${where} GROUP BY ${GROUP})`;
/** The same per chat, with only what it cost: a smaller index holds all of it. */
export const chatsOf = (where: string) =>
  `(SELECT r.session_id, COUNT(*) AS requests, SUM(r.cost_usd) AS cost_usd, SUM(r.cost_usd IS NULL) AS unpriced FROM requests r WHERE ${where} GROUP BY r.session_id)`;

/** Usage columns over groups `r`; 0 where a LEFT JOIN found none. */
export const USAGE = `COALESCE(SUM(r.requests), 0) AS requests, COALESCE(SUM(r.input), 0) AS input, COALESCE(SUM(r.cache_write), 0) AS cache_write,
  COALESCE(SUM(r.cache_read), 0) AS cache_read, COALESCE(SUM(r.output), 0) AS output, COALESCE(SUM(r.cost_usd), 0) AS cost_usd, COALESCE(SUM(r.unpriced), 0) AS unpriced`;
/** Rerouted requests over groups `r`, judged once per group. */
export const REROUTED_COUNT = `COALESCE(SUM(CASE WHEN ${REROUTED_SQL} THEN r.requests END), 0) AS rerouted`;

/** Groups in the filter's window with their names: `r` = group, `a` = agent, `s` = session. Ends in a WHERE; bind with `filterParams`. */
export function spendFrom(db: Database, f: StatsFilter, by: readonly string[] = GROUP, sums = SUMS): string {
  const few = f.session == null && !db.query<{ x: number }, Params>(`SELECT 1 AS x FROM requests r WHERE r.ts >= $since AND ${BEFORE_END} LIMIT 1 OFFSET ${FEW}`).get({ since: f.since, until: f.until ?? null });
  // The unary plus keeps SQLite from using an index for that term, which is how it is told where to start.
  const ts = few ? "r.ts" : "+r.ts";
  const inner = [`${ts} >= $since`, f.until != null && `${ts} < $until`,f.session != null && "r.session_id = $session", f.model != null && "r.model = $model"];
  const outer = [
    f.project != null && "instr(s.project_cwd, $project) > 0",
    f.projects?.length && "s.project_cwd IN (SELECT value FROM json_each($projects))",
    f.role != null && `${KEY.role} = $role`,
  ];
  return `FROM (SELECT ${by}, ${sums} FROM requests r WHERE ${inner.filter(Boolean).join(" AND ")} GROUP BY ${few ? by.map((c) => `+${c}`) : by}) r
    ${NAMES} WHERE ${outer.filter(Boolean).join(" AND ") || "TRUE"}`;
}

/** Sums of one group, or of the part of it in a slice of time. `cost_usd` is null when no request has a known price. */
export interface Sums {
  requests: number; input: number; cache_write: number; cache_read: number; output: number; cost_usd: number | null; unpriced: number;
  first_ts: string; last_ts: string;
}
/** One group with its names; `agent` is the named agent that made the requests, null for a plain chat or an untyped helper. */
export interface SpendGroup extends Sums {
  session_id: string; agent_id: string | null; model: string; requested_model: string | null;
  role: string; project: string; agent: string | null; rerouted: 0 | 1;
}

/** Every group of the window, for a page that answers several questions from one reading. */
export function spendGroups(db: Database, f: StatsFilter): SpendGroup[] {
  return db.query<SpendGroup, Params>(
    `SELECT r.*, ${KEY.role} AS role, ${KEY.project} AS project, CASE WHEN r.agent_id IS NOT NULL THEN a.agent_type ELSE s.main_agent END AS agent,
      ${REROUTED_SQL} AS rerouted ${spendFrom(db, f)}`,
  ).all(filterParams(f));
}

/** The first request of one slice of time and the slice's label. */
export interface Cut<T> { at: string; label: T }

/**
 * Where the slices of `since..until` begin, oldest first; slices without requests are left out. `label` is SQL over `r.ts` that never
 * falls as time goes on, `below` sorts before every label, `next` gives a time surely before the slice after `label` begins.
 * The edges are read from the requests themselves, so a slice holds exactly the requests its label names.
 */
export function cutsOf<T extends string | number>(db: Database, f: Pick<StatsFilter, "since" | "until">, label: string, params: Params, below: T, next: (label: T) => string): Cut<T>[] {
  const first = db.query<Cut<T>, Params>(`SELECT r.ts AS at, ${label} AS label FROM requests r WHERE r.ts >= $from AND ${BEFORE_END} AND ${label} > $below ORDER BY r.ts LIMIT 1`);
  const find = (from: string, last: T) => first.get({ ...params, from, until: f.until ?? null, below: last });
  const cuts: Cut<T>[] = [];
  for (let c = find(f.since, below); c; ) {
    cuts.push(c);
    const from = next(c.label);
    c = find(from > c.at ? from : c.at, c.label);
  }
  return cuts;
}

/** Calls `add` with the sums of every group in every slice it has requests in. Most groups lie in one slice; only the others are read again. */
export function bySlice<T>(db: Database, groups: readonly SpendGroup[], cuts: readonly Cut<T>[], until: string | undefined, add: (g: SpendGroup, label: T, sums: Sums) => void): void {
  const part = db.query<Sums, Params>(`SELECT ${SUMS} FROM requests r
    WHERE r.session_id = $session AND r.agent_id IS $agent AND r.model = $model AND r.requested_model IS $requested AND r.ts >= $from AND r.ts < $to`);
  for (const g of groups) {
    for (const [i, { at: from, label }] of cuts.entries()) {
      const to = cuts[i + 1]?.at ?? until ?? OPEN_END;
      if (g.last_ts < from) break;
      if (g.first_ts >= to) continue;
      if (g.first_ts >= from && g.last_ts < to) add(g, label, g);
      else {
        const sums = part.get({ session: g.session_id, agent: g.agent_id, model: g.model, requested: g.requested_model, from, to })!;
        if (sums.requests) add(g, label, sums);
      }
    }
  }
}
