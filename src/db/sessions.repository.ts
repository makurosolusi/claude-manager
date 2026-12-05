import type { Database } from "bun:sqlite";
import { MAX_GROUPS, SESSION_STATUS_MIN, type ArchivedMode, type ArchivedReason, type SessionListRow, type FacetCount, type GroupRow, type SessionFacets, type SessionGroupBy, type SessionGroups, type SessionQuery, type SessionRow, type SessionSort, type Page, type ModelShare, type SessionTotals, type DayTotal, MAX_DAYS } from "../server/dashboard.types.ts";
import { paged, primaryModel, SESSION_GROUPED, USAGE, withModel, type PageQuery } from "./dashboard.repository.ts";
import { ARCHIVED_SQL, MANUAL_SQL } from "./sessions.archive.repository.ts";
import { FAMILY_SQL, KEY, listParam, type Params, type StatsFilter } from "./stats.repository.ts";

/** StatsFilter plus the sessions-only facets; `project` substring is ignored here, `projects` is exact. */
export interface SessionFilter extends StatsFilter {
  families?: string[];
  roles?: string[];
  statuses?: string[];
  /** Archive state filter; absent = include (the API defaults to exclude). */
  archived?: ArchivedMode;
  /** Count 0-request sessions as archived (config `archiveEmptySessions`); absent = false. */
  archiveEmpty?: boolean;
}

type Dim = "project" | "family" | "role" | "status";

const MINUTE_MS = 60_000;
/** Worker roles listed per row (the faces stack) and models in the row's mix tooltip. */
const TEAM_FACES = 3;
const MIX_MODELS = 4;
const PROJECT_FACET_LIMIT = 50;
const IN = (param: string) => `IN (SELECT value FROM json_each(${param}))`;
const FAMILY = FAMILY_SQL(primaryModel("s.id"));
const STATUS = "CASE WHEN s.last_ts >= $liveCut THEN 'live' WHEN s.last_ts >= $idleCut THEN 'idle' ELSE 'ended' END";
const ROLE_EXISTS = `EXISTS (SELECT 1 FROM requests r LEFT JOIN agents a ON a.id = r.agent_id
  WHERE r.session_id = s.id AND ${KEY.role} ${IN("$roles")})`;

// ponytail: q and the primary-family filter scan the window's sessions/requests; materialise sessions.primary_model at ingest past ~1M requests.
const WHERE = `s.last_ts >= $since AND ($until IS NULL OR s.last_ts < $until) AND ($projects IS NULL OR s.project_cwd ${IN("$projects")})
  AND ($q IS NULL OR instr(lower(coalesce(s.title, '') || ' ' || s.id || ' ' || coalesce(s.project_cwd, '')), lower($q)) > 0)
  AND ($families IS NULL OR ${FAMILY} ${IN("$families")}) AND ($roles IS NULL OR ${ROLE_EXISTS})
  AND ($statuses IS NULL OR ${STATUS} ${IN("$statuses")})
  AND ($archived = 'include' OR ${ARCHIVED_SQL("s")} = ($archived = 'only'))`;
// Per returned (already limited) row: a primary-key lookup, never a scan.
const REASON = `CASE WHEN EXISTS (SELECT 1 FROM sessions x WHERE x.id = w.id AND ${MANUAL_SQL("x")}) THEN 'manual'
  WHEN $archiveEmpty AND w.requests = 0 THEN 'empty' END`;
// Title inputs and the row's team and model mix, per returned (already limited) row: index lookups by session id.
// ponytail: first_tool orders the session's tool calls by ts (index is session_id, name); add (session_id, ts) if huge sessions slow the page.
const ROW_EXTRAS = `(SELECT p.text FROM prompts p WHERE p.session_id = w.id AND p.agent_id IS NULL AND p.text IS NOT NULL ORDER BY p.ts LIMIT 1) AS first_prompt,
  (SELECT t.name FROM tool_calls t WHERE t.session_id = w.id ORDER BY t.ts LIMIT 1) AS first_tool,
  (SELECT json_group_array(k) FROM (SELECT COALESCE(ag.agent_type, 'subagent') AS k FROM agents ag WHERE ag.session_id = w.id GROUP BY k ORDER BY COUNT(*) DESC, k LIMIT ${TEAM_FACES})) AS workers_json,
  (SELECT json_group_array(json_object('model', x.model, 'requests', x.n)) FROM (SELECT m.model, COUNT(*) AS n FROM requests m WHERE m.session_id = w.id GROUP BY m.model ORDER BY n DESC, m.model LIMIT ${MIX_MODELS}) x) AS mix_json`;

const SORT_SQL: Record<SessionSort, string> = {
  last: "last_ts",
  cost: "cost_usd",
  requests: "requests",
  tokens: "input + output + cache_read + cache_write",
  agents: "agents",
};

const GROUP_KEY: Record<Exclude<SessionGroupBy, "role">, string> = { project: "COALESCE(s.project_cwd, '(unknown)')", family: FAMILY, status: STATUS };
// A session joins every role group it has requests in (as the role facet and filter count it), with that role's usage.
const ROLE_FROM = `FROM sessions s JOIN requests r ON r.session_id = s.id LEFT JOIN agents a ON a.id = r.agent_id WHERE ${WHERE}`;

function bind(f: SessionFilter, q: string | undefined, now: number, skip?: Dim): Params {
  const off = (d: Dim) => d === skip;
  return {
    since: f.since,
    until: f.until ?? null,
    projects: off("project") ? null : listParam(f.projects),
    q: q ?? null,
    families: off("family") ? null : listParam(f.families),
    roles: off("role") ? null : listParam(f.roles),
    statuses: off("status") ? null : listParam(f.statuses),
    archived: f.archived ?? "include",
    archiveEmpty: f.archiveEmpty ? 1 : 0,
    liveCut: new Date(now - SESSION_STATUS_MIN.live * MINUTE_MS).toISOString(),
    idleCut: new Date(now - SESSION_STATUS_MIN.idle * MINUTE_MS).toISOString(),
  };
}

/** Sessions matching the filters, sorted by `q.sort` (id breaks ties), with whole-session totals; `now` drives `status`. */
export function sessionsPage(db: Database, f: SessionFilter, p: PageQuery, q: SessionQuery = { sort: "last", dir: "desc" }, now = Date.now()): SessionsPage {
  const order = `${SORT_SQL[q.sort]} ${q.dir}, id`;
  // WHERE only reads sessions columns, so sort=last can pick the page's ids off the sessions_last_ts index and join
  // requests for those rows only; the aggregate sorts need every row's totals before LIMIT.
  const rows = q.sort === "last"
    ? `${SESSION_GROUPED} WHERE s.id IN (SELECT s.id FROM sessions s WHERE ${WHERE} ORDER BY s.last_ts ${q.dir}, s.id LIMIT $limit OFFSET $offset) GROUP BY s.id`
    : `SELECT * FROM (${SESSION_GROUPED} WHERE ${WHERE} GROUP BY s.id) ORDER BY ${order} LIMIT $limit OFFSET $offset`;
  const limited = withModel(rows, order);
  const page = paged<SessionRow & RawExtras & { archived_reason: ArchivedReason | null }>(
    db,
    p,
    `SELECT w.*, ${REASON} AS archived_reason, ${ROW_EXTRAS} FROM (${limited}) w ORDER BY ${order}`,
    `SELECT COUNT(*) AS n FROM sessions s WHERE ${WHERE}`,
    bind(f, q.q, now),
  );
  const counts = db
    .query<{ archived_count: number }, Params>(`SELECT COALESCE(SUM(${ARCHIVED_SQL("s")}), 0) AS archived_count FROM sessions s WHERE ${WHERE}`)
    .get(bind({ ...f, archived: "include" }, q.q, now))!;
  const items = page.items.map(({ workers_json, mix_json, ...r }) => ({ ...r, archived: r.archived_reason !== null, workers: JSON.parse(workers_json) as string[], mix: JSON.parse(mix_json) as ModelShare[] }));
  return { ...page, items, ...counts };
}

interface RawExtras { first_prompt: string | null; first_tool: string | null; workers_json: string; mix_json: string }
/** A sessionsPage row: the list row plus the raw title inputs, which the API turns into the title and drops. */
export type SessionPageRow = Omit<SessionListRow, "title_source"> & Pick<RawExtras, "first_prompt" | "first_tool">;
/** sessionsPage result: rows with their archive state, plus the archived count of the whole filtered range. */
export type SessionsPage = Page<SessionPageRow> & { archived_count: number };

/** Session count, requests and whole-session cost of every matching session, and how many are live now. */
export function sessionTotals(db: Database, f: SessionFilter, q: string | undefined, now = Date.now()): SessionTotals {
  return db.query<SessionTotals, Params>(
    `SELECT COUNT(DISTINCT s.id) AS sessions, COUNT(r.message_id) AS requests, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
      COALESCE(SUM(r.message_id IS NOT NULL AND r.cost_usd IS NULL), 0) AS unpriced, COUNT(DISTINCT CASE WHEN s.last_ts >= $liveCut THEN s.id END) AS live
    FROM sessions s LEFT JOIN requests r ON r.session_id = s.id WHERE ${WHERE}`,
  ).get(bind(f, q, now))!;
}

/** Sessions and whole-session cost per local day of `last_ts` over every matching session; `tzMinutes` is the viewer's UTC offset. */
export function sessionDays(db: Database, f: SessionFilter, q: string | undefined, tzMinutes: number, now = Date.now()): DayTotal[] {
  // ponytail: one fixed offset for the whole range, so a DST change inside it can shift a day's edge by an hour.
  const shift = `${tzMinutes >= 0 ? "+" : "-"}${Math.abs(Math.trunc(tzMinutes))} minutes`;
  return db.query<DayTotal, Params>(
    `SELECT strftime('%Y-%m-%d', s.last_ts, $shift) AS key, COUNT(DISTINCT s.id) AS count, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
      COALESCE(SUM(r.message_id IS NOT NULL AND r.cost_usd IS NULL), 0) AS unpriced
    FROM sessions s LEFT JOIN requests r ON r.session_id = s.id WHERE ${WHERE} GROUP BY key ORDER BY key DESC LIMIT $limit`,
  ).all({ ...bind(f, q, now), shift, limit: MAX_DAYS });
}

const facet = (db: Database, sql: string, params: Params) => db.query<FacetCount, Params>(sql).all(params);
const BY_COUNT = "ORDER BY count DESC, value";

/** Session counts per project/family/role/status; each dimension applies every filter except its own. */
export function sessionFacets(db: Database, f: SessionFilter, q: string | undefined, now = Date.now()): SessionFacets {
  const run = (dim: Dim, sql: string) => facet(db, sql, bind(f, q, now, dim));
  return {
    project: run("project", `SELECT s.project_cwd AS value, COUNT(*) AS count FROM sessions s WHERE ${WHERE} AND s.project_cwd IS NOT NULL GROUP BY value ${BY_COUNT} LIMIT ${PROJECT_FACET_LIMIT}`),
    family: run("family", `SELECT ${FAMILY} AS value, COUNT(*) AS count FROM sessions s WHERE ${WHERE} GROUP BY value ${BY_COUNT}`),
    role: run("role", `SELECT ${KEY.role} AS value, COUNT(DISTINCT s.id) AS count FROM sessions s JOIN requests r ON r.session_id = s.id LEFT JOIN agents a ON a.id = r.agent_id WHERE ${WHERE} GROUP BY value ${BY_COUNT}`),
    status: run("status", `SELECT ${STATUS} AS value, COUNT(*) AS count FROM sessions s WHERE ${WHERE} GROUP BY value ${BY_COUNT}`),
  };
}

/** Per-group session count and whole-session usage over every matching session (not one page), most expensive first. */
export function sessionGroups(db: Database, by: SessionGroupBy, f: SessionFilter, q: string | undefined, now = Date.now()): SessionGroups {
  const params = bind(f, q, now);
  if (by === "role") {
    const groups = db.query<GroupRow, Params>(
      `SELECT ${KEY.role} AS key, COUNT(DISTINCT s.id) AS count, MAX(s.last_ts) AS last_ts, ${USAGE} ${ROLE_FROM} GROUP BY key ORDER BY cost_usd DESC, count DESC, key LIMIT $limit`,
    ).all({ ...params, limit: MAX_GROUPS });
    return { by, groups, total_groups: db.query<{ n: number }, Params>(`SELECT COUNT(DISTINCT ${KEY.role}) AS n ${ROLE_FROM}`).get(params)!.n };
  }
  const inner = `SELECT s.id, s.last_ts, ${GROUP_KEY[by]} AS key FROM sessions s WHERE ${WHERE}`;
  const groups = db
    .query<GroupRow, Params>(
      `SELECT g.key AS key, COUNT(DISTINCT g.id) AS count, MAX(g.last_ts) AS last_ts, ${USAGE}
      FROM (${inner}) g LEFT JOIN requests r ON r.session_id = g.id GROUP BY g.key ORDER BY cost_usd DESC, count DESC, key LIMIT $limit`,
    )
    .all({ ...params, limit: MAX_GROUPS });
  const total_groups = db.query<{ n: number }, Params>(`SELECT COUNT(DISTINCT key) AS n FROM (${inner})`).get(params)!.n;
  return { by, groups, total_groups };
}
