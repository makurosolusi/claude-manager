// What the questions over recorded requests have in common: the filter, the names a request goes by, and when it was rerouted.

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

/** SQL bindings for a StatsFilter. */
export const filterParams = (f: StatsFilter): Params => ({
  since: f.since,
  until: f.until ?? null,
  project: f.project ?? null,
  projects: listParam(f.projects),
  session: f.session ?? null, model: f.model ?? null, role: f.role ?? null,
});

/** The names of `r`: its agent and its session, either of which may be missing. */
export const NAMES = "LEFT JOIN agents a ON a.id = r.agent_id LEFT JOIN sessions s ON s.id = r.session_id";
export const FROM = `FROM requests r ${NAMES}`;
