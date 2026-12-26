import type { Database } from "bun:sqlite";

export const GROUP_BY = ["model", "role", "project", "day", "session"] as const;
export type GroupBy = (typeof GROUP_BY)[number];

export interface StatsFilter {
  /** ISO timestamp lower bound (inclusive). */
  since: string;
  /** ISO timestamp upper bound (exclusive); open-ended when absent. */
  until?: string;
  /** Substring of the session's project cwd. */
  project?: string;
  /** Exact project cwd values (dashboard); ANDed with `project`. */
  projects?: string[];
  /** Exact session id. */
  session?: string;
  /** Exact served model. */
  model?: string;
  /** Exact role, as `KEY.role` names it. */
  role?: string;
}

export interface UsageRow {
  key: string;
  requests: number;
  input: number;
  cache_write: number;
  cache_read: number;
  output: number;
  cost_usd: number;
  /** Requests whose model has no known rates (excluded from cost_usd). */
  unpriced: number;
}

/** Window totals plus the number of distinct sessions that made requests in it and how many requests were served by another model than requested. */
export type Totals = Omit<UsageRow, "key"> & { sessions: number; rerouted: number };

/** Estimated cost and request count for one model on one day. */
export interface DayModelRow {
  day: string;
  model: string;
  cost_usd: number;
  requests: number;
}

/** SQL named-parameter bag. */
export type Params = Record<string, string | number | null>;

// Role of a request: the subagent's type, else the session's main agent (`claude --agent X`), else plain main.
export const KEY: Record<GroupBy, string> = {
  model: "r.model",
  role: "CASE WHEN r.agent_id IS NOT NULL THEN COALESCE(a.agent_type, 'subagent') ELSE COALESCE(s.main_agent, 'main') END",
  project: "COALESCE(s.project_cwd, '(unknown)')",
  day: "date(r.ts, 'localtime')", // the computer's local day, as the daily limit counts (`dayStart`)
  session: "r.session_id",
};

/** Request filter for StatsFilter; expects `r` = requests, `s` = sessions. Bind with `filterParams`. */
export const WHERE = `r.ts >= $since AND ($until IS NULL OR r.ts < $until) AND ($project IS NULL OR instr(s.project_cwd, $project) > 0)
  AND ($projects IS NULL OR s.project_cwd IN (SELECT value FROM json_each($projects)))
  AND ($session IS NULL OR r.session_id = $session) AND ($model IS NULL OR r.model = $model)
  AND ($role IS NULL OR ${KEY.role.replace("a.agent_type", "(SELECT x.agent_type FROM agents x WHERE x.id = r.agent_id)")} = $role)`;

/** Binds a string list for `json_each($x)`; null = no filter. */
export const listParam = (v?: readonly string[]): string | null => (v?.length ? JSON.stringify(v) : null);

/** Model family of a SQL model-id expression; mirrors `modelFamily()` in the web bundle. */
export const FAMILY_SQL = (col: string) =>
  `CASE WHEN instr(lower(${col}), 'opus') > 0 THEN 'opus' WHEN instr(lower(${col}), 'sonnet') > 0 THEN 'sonnet' WHEN instr(lower(${col}), 'haiku') > 0 THEN 'haiku' WHEN instr(lower(${col}), 'fable') > 0 THEN 'fable' ELSE 'other' END`;

/** Mirrors `normalizeModel()` in the web bundle: trim, lowercase, drop a trailing `[1m]`, then a trailing `-YYYYMMDD`. */
export const NORMALIZE_SQL = (col: string) => {
  const lowered = `lower(trim(${col}))`;
  const noWindow = `CASE WHEN substr(${lowered}, -4) = '[1m]' THEN substr(${lowered}, 1, length(${lowered}) - 4) ELSE ${lowered} END`;
  return `CASE WHEN (${noWindow}) GLOB '*-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]' THEN substr(${noWindow}, 1, length(${noWindow}) - 9) ELSE ${noWindow} END`;
};

/** True (1) when a request was served by another model than it asked for; unknown requested model (NULL) is never rerouted. */
export const REROUTED_SQL = `(r.requested_model IS NOT NULL AND ${NORMALIZE_SQL("r.requested_model")} != ${NORMALIZE_SQL("r.model")})`;
/** Rerouted request count over a group of `r` rows; 0 when the group has none (LEFT JOIN-safe). */
export const REROUTED_COUNT = `COALESCE(SUM(${REROUTED_SQL}), 0) AS rerouted`;

/** SQL bindings for `WHERE`. */
export const filterParams = (f: StatsFilter): Params => ({
  since: f.since,
  until: f.until ?? null,
  project: f.project ?? null,
  projects: listParam(f.projects),
  session: f.session ?? null, model: f.model ?? null, role: f.role ?? null,
});

export const FROM = "FROM requests r LEFT JOIN agents a ON a.id = r.agent_id LEFT JOIN sessions s ON s.id = r.session_id";

/** Token and cost totals grouped by one dimension, most expensive first (days: newest first). */
export function usageBy(db: Database, by: GroupBy, f: StatsFilter, limit: number): UsageRow[] {
  const order = by === "day" ? "key DESC" : "cost_usd DESC, requests DESC";
  return db
    .query<UsageRow, Params>(
      `SELECT ${KEY[by]} AS key, COUNT(*) AS requests, SUM(r.input) AS input, SUM(r.cache_5m + r.cache_1h) AS cache_write,
        SUM(r.cache_read) AS cache_read, SUM(r.output) AS output, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
        SUM(r.cost_usd IS NULL) AS unpriced
      ${FROM} WHERE ${WHERE} GROUP BY key ORDER BY ${order} LIMIT $limit`,
    )
    .all({ ...filterParams(f), limit });
}

/** Window `since..until` of equal length right before `f.since`; null for all-time (since = epoch 0). */
export function prevFilter(f: StatsFilter, now: number): StatsFilter | null {
  const since = Date.parse(f.since);
  if (since <= 0) return null;
  return { ...f, since: new Date(since - (now - since)).toISOString(), until: f.since };
}

/** Whole-window totals including the distinct session count. */
export function totals(db: Database, f: StatsFilter): Totals {
  return db
    .query<Totals, Params>(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(r.input), 0) AS input, COALESCE(SUM(r.cache_5m + r.cache_1h), 0) AS cache_write,
        COALESCE(SUM(r.cache_read), 0) AS cache_read, COALESCE(SUM(r.output), 0) AS output, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
        COALESCE(SUM(r.cost_usd IS NULL), 0) AS unpriced, COUNT(DISTINCT r.session_id) AS sessions,
        ${REROUTED_COUNT}
      FROM requests r LEFT JOIN sessions s ON s.id = r.session_id WHERE ${WHERE}`,
    )
    .get(filterParams(f))!;
}

/** Whole-window totals in the shape `stats` prints (no session or rerouted count, so its output stays unchanged). */
export function usageTotal(db: Database, f: StatsFilter): Omit<UsageRow, "key"> {
  const { sessions: _s, rerouted: _r, ...usage } = totals(db, f);
  return usage;
}

/** Cost per (day, model) for the newest `limitDays` days that have data; same days as `usageBy(db, "day", f, limitDays)`. */
export function costByDayModel(db: Database, f: StatsFilter, limitDays: number): DayModelRow[] {
  return db
    .query<DayModelRow, Params>(
      `WITH days AS (SELECT DISTINCT ${KEY.day} AS day ${FROM} WHERE ${WHERE} ORDER BY day DESC LIMIT $limit)
      SELECT ${KEY.day} AS day, r.model AS model, COALESCE(SUM(r.cost_usd), 0) AS cost_usd, COUNT(*) AS requests
      ${FROM} WHERE ${WHERE} AND ${KEY.day} >= (SELECT MIN(day) FROM days)
      GROUP BY day, model ORDER BY day DESC, cost_usd DESC, model`,
    )
    .all({ ...filterParams(f), limit: limitDays });
}
