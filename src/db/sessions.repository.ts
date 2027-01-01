import { HOST_NOTE_SQL } from "../control/message.mark.ts";
import type { Database } from "bun:sqlite";
import { MAX_GROUPS, SESSION_STATUS_MIN, type ArchivedMode, type ArchivedReason, type SessionListRow, type FacetCount, type GroupRow, type SessionFacets, type SessionGroupBy, type SessionGroups, type SessionQuery, type SessionRow, type SessionSort, type Page, type ModelShare, type SessionTotals, type DayTotal, MAX_DAYS } from "../server/dashboard.types.ts";
import { pageParams, primaryModel, SESSION_GROUPED, withModel, withPicked, type PageQuery } from "./dashboard.repository.ts";
import { ARCHIVED_SQL, MANUAL_SQL } from "./sessions.archive.repository.ts";
import { FAMILY_SQL, KEY, listParam, type Params, type StatsFilter } from "./spend.keys.ts";
import { chatsOf, groupsOf, USAGE } from "./spend.source.ts";

/** StatsFilter plus the sessions-only facets; `project` substring is ignored here, `projects` is exact. */
export interface SessionFilter extends StatsFilter {
  families?: string[];
  roles?: string[];
  statuses?: string[];
  /** Archive state filter; absent = include (the API defaults to exclude). */
  archived?: ArchivedMode;
  /** Count 0-request sessions as archived (always on in the dashboard and CLI); absent = false. */
  archiveEmpty?: boolean;
}

type Dim = "project" | "family" | "role" | "status";

const MINUTE_MS = 60_000;
/** Worker roles listed per row (the faces stack) and models in the row's mix tooltip. */
const TEAM_FACES = 3;
const MIX_MODELS = 4;
/** Most prompt characters read for a title (the title itself is shorter). */
const PROMPT_CHARS = 400;
const PROJECT_FACET_LIMIT = 50;
const IN = (param: string) => `IN (SELECT value FROM json_each(${param}))`;
// Named once in a subquery: the family test mentions the model four times. A session without requests has none: 'other'.
const FAMILY = `COALESCE((SELECT ${FAMILY_SQL("p.model")} FROM ${primaryModel("s.id")} p), 'other')`;
const STATUS = "CASE WHEN s.last_ts >= $liveCut THEN 'live' WHEN s.last_ts >= $idleCut THEN 'idle' ELSE 'ended' END";
const ROLE_EXISTS = `EXISTS (SELECT 1 FROM (SELECT DISTINCT x.agent_id FROM requests x WHERE x.session_id = s.id) r LEFT JOIN agents a ON a.id = r.agent_id
  WHERE ${KEY.role} ${IN("$roles")})`;

// ponytail: q and the primary-family filter scan the window's sessions/requests; materialise sessions.primary_model at ingest past ~1M requests.
const WHERE = `s.last_ts >= $since AND ($until IS NULL OR s.last_ts < $until) AND ($projects IS NULL OR s.project_cwd ${IN("$projects")})
  AND ($q IS NULL OR instr(lower(coalesce(s.title, '') || ' ' || s.id || ' ' || coalesce(s.project_cwd, '')), lower($q)) > 0)
  AND ($families IS NULL OR ${FAMILY} ${IN("$families")}) AND ($roles IS NULL OR ${ROLE_EXISTS})
  AND ($statuses IS NULL OR ${STATUS} ${IN("$statuses")})
  AND ($archived = 'include' OR ${ARCHIVED_SQL("s")} = ($archived = 'only'))`;
// Per returned (already limited) row: a primary-key lookup, never a scan.
const REASON = `CASE WHEN EXISTS (SELECT 1 FROM sessions x WHERE x.id = w.id AND ${MANUAL_SQL("x")}) THEN 'manual'
  WHEN $archiveEmpty AND w.requests = 0 THEN 'empty' END`;
// Title inputs and the row's team and model mix, per returned (already limited) row: index lookups by session id. The prompt
// (capped, so a huge paste never leaves SQLite) and first tool are read only for rows without Claude's title; the prompt
// only when `$titles` is on (the API with storePromptText). The CLI list skips all of it (NO_EXTRAS).
// The first tool is found over the tools' names and each one's first call, all from indexes: the calls themselves are never read.
const FIRST_TOOL = (id: string) => `(SELECT f.name FROM (SELECT n.name, (SELECT MIN(t.ts) FROM tool_calls t WHERE t.name = n.name AND t.session_id = ${id}) AS at
  FROM (SELECT DISTINCT t.name FROM tool_calls t WHERE t.session_id = ${id}) n) f ORDER BY f.at, f.name LIMIT 1)`;
const UNTITLED = "NULLIF(trim(w.title), '') IS NULL";
const ROW_EXTRAS = `CASE WHEN $titles AND ${UNTITLED} THEN (SELECT substr(p.text, 1, ${PROMPT_CHARS}) FROM prompts p WHERE p.session_id = w.id AND p.agent_id IS NULL AND p.text IS NOT NULL ORDER BY ${HOST_NOTE_SQL}, p.ts LIMIT 1) END AS first_prompt,
  CASE WHEN ${UNTITLED} THEN ${FIRST_TOOL("w.id")} END AS first_tool,
  (SELECT json_group_array(k) FROM (SELECT COALESCE(ag.agent_type, 'subagent') AS k FROM agents ag WHERE ag.session_id = w.id GROUP BY k ORDER BY COUNT(*) DESC, k LIMIT ${TEAM_FACES})) AS workers_json,
  (SELECT json_group_array(json_object('model', x.model, 'requests', x.n)) FROM (SELECT m.model, SUM(m.requests) AS n FROM g m WHERE m.session_id = w.id GROUP BY m.model ORDER BY n DESC, m.model LIMIT ${MIX_MODELS}) x) AS mix_json`;
/** The CLI list: no team, mix or title lookups at all. */
const NO_EXTRAS = "NULL AS first_prompt, NULL AS first_tool, '[]' AS workers_json, '[]' AS mix_json";

const SORT_SQL: Record<SessionSort, string> = {
  last: "last_ts",
  cost: "cost_usd",
  requests: "requests",
  tokens: "input + output + cache_read + cache_write",
  agents: "agents",
};

const GROUP_KEY: Record<Exclude<SessionGroupBy, "role">, string> = { project: "COALESCE(s.project_cwd, '(unknown)')", family: FAMILY, status: STATUS };
/** Starts a query over the matching sessions, `pick`; each answer then reads their requests once. */
const PICKED = (columns: string) => `WITH pick AS MATERIALIZED (SELECT s.id, ${columns} FROM sessions s WHERE ${WHERE})`;
const OF_PICKED = "r.session_id IN (SELECT id FROM pick)";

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

/** What sessionsPage adds per row: `extras` = team, model mix and title inputs (default on); `titles` = read the first prompt and tool of untitled rows. */
export interface RowOptions { extras?: boolean; titles?: boolean }

type RawRow = SessionRow & RawExtras & { archived_reason: ArchivedReason | null };
/** `ids` picks the sessions, `limited` chooses rows among them. */
const rowSql = (ids: string, limited: string, order: string, o: RowOptions) =>
  `${withPicked(ids)} SELECT w.*,${REASON} AS archived_reason, ${o.extras === false ? NO_EXTRAS : ROW_EXTRAS} FROM (${limited}) w ORDER BY ${order}`;
const listed = ({ workers_json, mix_json, ...r }: RawRow): SessionPageRow =>
  ({ ...r, archived: r.archived_reason !== null, workers: JSON.parse(workers_json) as string[], mix: JSON.parse(mix_json) as ModelShare[] });
const rowParams = (f: SessionFilter, q: string | undefined, now: number, o: RowOptions): Params => ({ ...bind(f, q, now), titles: o.titles ? 1 : 0 });

/** Sessions matching the filters, sorted by `q.sort` (id breaks ties), with whole-session totals; `now` drives `status`. */
export function sessionsPage(db: Database, f: SessionFilter, p: PageQuery, q: SessionQuery = { sort: "last", dir: "desc" }, now = Date.now(), o: RowOptions = {}): SessionsPage {
  const order = `${SORT_SQL[q.sort]} ${q.dir}, id`;
  // WHERE only reads sessions columns, so sort=last can pick the page's ids off the sessions_last_ts index and read
  // requests for those rows only; the aggregate sorts need every row's totals before LIMIT.
  const ids = `SELECT s.id FROM sessions s WHERE ${WHERE}`;
  const limit = "LIMIT $limit OFFSET $offset";
  const sql = q.sort === "last"
    ? rowSql(`${ids} ORDER BY s.last_ts ${q.dir}, s.id ${limit}`, withModel(SESSION_GROUPED, order), order, o)
    : rowSql(ids, withModel(`SELECT * FROM (${SESSION_GROUPED}) ORDER BY ${order} ${limit}`, order), order, o);
  const items = db.query<RawRow, Params>(sql).all({ ...rowParams(f, q.q, now, o), ...pageParams(p) }).map(listed);
  // Both counts come from one look at the whole range, archived or not.
  const counts = db
    .query<{ total: number; archived_count: number }, Params>(
      `SELECT COALESCE(SUM($wanted = 'include' OR x.archived = ($wanted = 'only')), 0) AS total, COALESCE(SUM(x.archived), 0) AS archived_count
      FROM (SELECT ${ARCHIVED_SQL("s")} AS archived FROM sessions s WHERE ${WHERE}) x`,
    )
    .get({ ...bind({ ...f, archived: "include" }, q.q, now), wanted: f.archived ?? "include" })!;
  return { items, page: p.page, pageSize: p.pageSize, ...counts };
}

/** The most expensive matching session (whole-session cost), or null when nothing cost anything: one query, no page counts. */
export function biggestSession(db: Database, f: SessionFilter, q: string | undefined, now = Date.now(), o: RowOptions = {}): SessionPageRow | null {
  const order = "cost_usd desc, id";
  const top = `SELECT * FROM (${SESSION_GROUPED}) WHERE cost_usd > 0 ORDER BY ${order} LIMIT 1`;
  const row = db.query<RawRow, Params>(rowSql(`SELECT s.id FROM sessions s WHERE ${WHERE}`, withModel(top, order), order, o)).get(rowParams(f, q, now, o));
  return row ? listed(row) : null;
}

/** Inputs of one session's derived title (see deriveTitle); the prompt only when `withPrompt`. */
export function titleInputs(db: Database, id: string, withPrompt: boolean): { first_prompt: string | null; first_tool: string | null } {
  return db.query<{ first_prompt: string | null; first_tool: string | null }, { id: string; titles: number }>(
    `SELECT CASE WHEN $titles THEN (SELECT substr(p.text, 1, ${PROMPT_CHARS}) FROM prompts p WHERE p.session_id = $id AND p.agent_id IS NULL AND p.text IS NOT NULL ORDER BY ${HOST_NOTE_SQL}, p.ts LIMIT 1) END AS first_prompt,
      ${FIRST_TOOL("$id")} AS first_tool`,
  ).get({ id, titles: withPrompt ? 1 : 0 })!;
}

interface RawExtras { first_prompt: string | null; first_tool: string | null; workers_json: string; mix_json: string }
/** A sessionsPage row: the list row plus the raw title inputs, which the API turns into the title and drops. */
export type SessionPageRow = Omit<SessionListRow, "title_source"> & Pick<RawExtras, "first_prompt" | "first_tool">;
/** sessionsPage result: rows with their archive state, plus the archived count of the whole filtered range. */
export type SessionsPage = Page<SessionPageRow> & { archived_count: number };

const totalsOf = (c: string, tag: string) => `COUNT(CASE WHEN ${c} THEN 1 END) AS ${tag}sessions,
  COALESCE(SUM(CASE WHEN ${c} THEN r.requests END), 0) AS ${tag}requests, COALESCE(SUM(CASE WHEN ${c} THEN r.cost_usd END), 0) AS ${tag}cost_usd,
  COALESCE(SUM(CASE WHEN ${c} THEN r.unpriced END), 0) AS ${tag}unpriced, COUNT(CASE WHEN ${c} AND s.last_ts >= $liveCut THEN 1 END) AS ${tag}live`;
type TotalsRow = Record<`${"" | "p_"}${keyof SessionTotals}`, number>;
const pick = (r: TotalsRow, tag: "" | "p_"): SessionTotals => ({ sessions: r[`${tag}sessions`], requests: r[`${tag}requests`], cost_usd: r[`${tag}cost_usd`], unpriced: r[`${tag}unpriced`], live: r[`${tag}live`] });

/**
 * Session count, requests and whole-session cost of every matching session, and how many are live now; with `prevSince`,
 * the same for the window `prevSince..f.since` from the same single scan.
 */
export function sessionTotals(db: Database, f: SessionFilter, q: string | undefined, now = Date.now(), prevSince?: string): { current: SessionTotals; prev: SessionTotals | null } {
  const cur = "s.last_ts >= $split";
  const r = db.query<TotalsRow, Params>(
    `${PICKED("s.last_ts")} SELECT ${totalsOf(cur, "")}, ${totalsOf(`NOT (${cur})`, "p_")} FROM pick s LEFT JOIN ${chatsOf(OF_PICKED)} r ON r.session_id = s.id`,
  ).get({ ...bind({ ...f, since: prevSince ?? f.since }, q, now), split: f.since })!;
  return { current: pick(r, ""), prev: prevSince ? pick(r, "p_") : null };
}

/** Sessions and whole-session cost per local day of `last_ts` over every matching session; `tzMinutes` is the viewer's UTC offset. */
export function sessionDays(db: Database, f: SessionFilter, q: string | undefined, tzMinutes: number, now = Date.now()): DayTotal[] {
  // ponytail: one fixed offset for the whole range, so a DST change inside it can shift a day's edge by an hour.
  const shift = `${tzMinutes >= 0 ? "+" : "-"}${Math.abs(Math.trunc(tzMinutes))} minutes`;
  return db.query<DayTotal, Params>(
    `${PICKED("s.last_ts")} SELECT strftime('%Y-%m-%d', s.last_ts, $shift) AS key, COUNT(*) AS count, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
      COALESCE(SUM(r.unpriced), 0) AS unpriced
    FROM pick s LEFT JOIN ${chatsOf(OF_PICKED)} r ON r.session_id = s.id GROUP BY key ORDER BY key DESC LIMIT $limit`,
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
    role: run("role", `${PICKED("s.main_agent")} SELECT ${KEY.role} AS value, COUNT(DISTINCT s.id) AS count
      FROM pick s JOIN (SELECT DISTINCT r.session_id, r.agent_id FROM requests r WHERE ${OF_PICKED}) r ON r.session_id = s.id LEFT JOIN agents a ON a.id = r.agent_id GROUP BY value ${BY_COUNT}`),
    status: run("status", `SELECT ${STATUS} AS value, COUNT(*) AS count FROM sessions s WHERE ${WHERE} GROUP BY value ${BY_COUNT}`),
  };
}

/**
 * Per-group session count and usage over every matching session (not one page), most expensive first. Usage is whole-session
 * except `by: "role"`, where a session counts in every role it used and the usage is that role's share of its requests.
 */
export function sessionGroups(db: Database, by: SessionGroupBy, f: SessionFilter, q: string | undefined, now = Date.now()): SessionGroups {
  const [columns, key, join] = by === "role"
    // A session joins every role group it has requests in (as the role facet and filter count it), with that role's usage.
    ? ["s.main_agent", KEY.role, `JOIN ${groupsOf(OF_PICKED)} r ON r.session_id = s.id LEFT JOIN agents a ON a.id = r.agent_id`]
    : [`${GROUP_KEY[by]} AS key`, "s.key", `LEFT JOIN ${groupsOf(OF_PICKED)} r ON r.session_id = s.id`];
  const groups = db.query<GroupRow, Params>(
    `${PICKED(`s.last_ts, ${columns}`)} SELECT ${key} AS key, COUNT(DISTINCT s.id) AS count, MAX(s.last_ts) AS last_ts, ${USAGE}
    FROM pick s ${join} GROUP BY 1 ORDER BY cost_usd DESC, count DESC, 1`,
  ).all(bind(f, q, now));
  return { by, groups: groups.slice(0, MAX_GROUPS), total_groups: groups.length };
}
