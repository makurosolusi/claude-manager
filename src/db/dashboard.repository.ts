import type { Database } from "bun:sqlite";
import type { AgentNode, Page, ProjectUsageRow, RoleRow, SessionRow, TimelineItem } from "../server/dashboard.types.ts";
import { isHidden } from "../projects/projects.hidden.ts";
import { groupsOf, OPEN_END, REROUTED_COUNT, spendFrom, spendGroups, USAGE } from "./spend.source.ts";
import { addUsage, byCost, byText, entry, filterParams, KEY, noUsage, type Params, type StatsFilter } from "./stats.repository.ts";

/** Page window: 1-based page number and its size. */
export type PageQuery = { page: number; pageSize: number };

/** The usage columns over single requests `r`, for a chat's own page; 0 where a LEFT JOIN found none. */
const REQUEST_USAGE = `COUNT(r.message_id) AS requests, COALESCE(SUM(r.input), 0) AS input,
  COALESCE(SUM(r.cache_5m + r.cache_1h), 0) AS cache_write, COALESCE(SUM(r.cache_read), 0) AS cache_read,
  COALESCE(SUM(r.output), 0) AS output, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
  COALESCE(SUM(r.message_id IS NOT NULL AND r.cost_usd IS NULL), 0) AS unpriced`;

// The requests_context index holds this expression (db.schema.ts); change both together or SQLite scans again.
const CONTEXT = "r.input + r.cache_read + r.cache_5m + r.cache_1h";
/** Starts a query over the sessions that `ids` picks: `pick` = their ids, `g` = the groups of all their requests, read once. */
export const withPicked = (ids: string) => `WITH pick(id) AS MATERIALIZED (${ids}), g AS MATERIALIZED ${groupsOf("r.session_id IN (SELECT id FROM pick)")}`;
/** The picked session rows with whole-session totals; goes after `withPicked`. */
export const SESSION_GROUPED = `SELECT s.id, s.title, s.project_cwd, s.git_branch, s.main_agent, s.first_ts, s.last_ts,
  (SELECT COUNT(*) FROM agents ag WHERE ag.session_id = s.id) AS agents, COUNT(DISTINCT r.model) AS models, ${USAGE}, ${REROUTED_COUNT}
  FROM sessions s LEFT JOIN g r ON r.session_id = s.id WHERE s.id IN (SELECT id FROM pick) GROUP BY s.id`;
// Most main-agent requests wins; sessions with no main requests fall back to the most requests overall. `counts` = requests per helper and model.
const mostUsed = (counts: string) => `SELECT m.model FROM ${counts} m GROUP BY m.model
  ORDER BY SUM(CASE WHEN m.agent_id IS NULL THEN m.requests ELSE 0 END) DESC, SUM(m.requests) DESC, m.model LIMIT 1`;
/** A session's main model as a subquery with one column `model`; no row when it has no requests. */
export const primaryModel = (idCol: string) =>
  `(${mostUsed(`(SELECT x.agent_id, x.model, COUNT(*) AS requests FROM requests x WHERE x.session_id = ${idCol} GROUP BY x.agent_id, x.model)`)})`;
const MAIN_MODEL = `(${mostUsed("(SELECT * FROM g WHERE g.session_id = pg.id)")}) AS model`;
/** Adds `model` to an already-limited session row set, so the correlated subquery runs at most once per returned row. */
export const withModel = (limited: string, order: string) => `SELECT pg.*, ${MAIN_MODEL} FROM (${limited}) pg ORDER BY ${order}`;

/** `$limit` / `$offset` bindings for a page. */
export const pageParams = (p: PageQuery): Params => ({ limit: p.pageSize, offset: (p.page - 1) * p.pageSize });
const splitModels = (m: string | null) => (m ? m.split(",") : []);

/** Runs an items query and its count query as one Page. */
export function paged<T>(db: Database, p: PageQuery, itemsSql: string, countSql: string, params: Params): Page<T> {
  const items = db.query<T, Params>(itemsSql).all({ ...params, ...pageParams(p) });
  const total = db.query<{ n: number }, Params>(countSql).get(params)!.n;
  return { items, page: p.page, pageSize: p.pageSize, total };
}

/** Which projects /api/projects returns: only visible ones, only hidden ones, or both. */
export type HiddenMode = "exclude" | "only" | "include";

/** One page of rows that are already in order. */
const slicePage = <T>(rows: T[], p: PageQuery): Page<T> => ({ items: rows.slice((p.page - 1) * p.pageSize, p.page * p.pageSize), page: p.page, pageSize: p.pageSize, total: rows.length });

/** Usage per project in the filter window, most expensive first; `hidden` lists the hidden cwds, `mode` filters items and total, `hidden_count` ignores the mode. */
export function projectsPage(db: Database, f: StatsFilter, p: PageQuery, hidden: readonly string[] = [], mode: HiddenMode = "exclude", groups = spendGroups(db, f)): Page<ProjectUsageRow> & { hidden_count: number } {
  const rows = new Map<string, ProjectUsageRow>();
  const chats = new Set<string>();
  for (const g of groups) {
    const row = entry(rows, g.project, () => ({ project: g.project, hidden: isHidden(g.project, hidden), sessions: 0, last_ts: g.last_ts, ...noUsage() }));
    // A chat belongs to one project, so it is new to its row when it is new at all.
    if (!chats.has(g.session_id)) { chats.add(g.session_id); row.sessions++; }
    if (row.last_ts === null || g.last_ts > row.last_ts) row.last_ts = g.last_ts;
    addUsage(row, g);
  }
  const all = [...rows.values()].sort((a, b) => byCost(a, b) || byText(a.project, b.project));
  const listed = mode === "include" ? all : all.filter((r) => r.hidden === (mode === "only"));
  return { ...slicePage(listed, p), hidden_count: all.filter((r) => r.hidden).length };
}

/** One session with whole-session totals (main agent + subagents), or undefined. */
export function sessionById(db: Database, id: string): SessionRow | undefined {
  return db.query<SessionRow, Params>(`${withPicked("SELECT $id")} ${withModel(SESSION_GROUPED, "pg.id")}`).get({ id }) ?? undefined;
}

type AgentDbRow = Omit<AgentNode, "models"> & { models: string | null };

/** A session's subagents with their own totals; parent is the agent that issued the spawning tool call (NULL = main). */
export function sessionAgents(db: Database, sessionId: string): AgentNode[] {
  return db
    .query<AgentDbRow, Params>(
      `SELECT a.id, tc.agent_id AS parent_agent_id, a.agent_type, a.description, a.spawn_depth, MIN(r.ts) AS first_ts,
        group_concat(DISTINCT r.model) AS models, ${REQUEST_USAGE}
      FROM agents a LEFT JOIN tool_calls tc ON tc.tool_use_id = a.tool_use_id LEFT JOIN requests r ON r.agent_id = a.id
      WHERE a.session_id = $id GROUP BY a.id ORDER BY first_ts IS NULL, first_ts, a.id`,
    )
    .all({ id: sessionId })
    .map((a) => ({ ...a, models: splitModels(a.models) }));
}

type TimelineDbRow = Omit<TimelineItem, "models"> & { models: string | null };

/** Main-agent user prompts, oldest first; each sums every session request (subagents too) until the next prompt. */
export function timelinePage(db: Database, sessionId: string, p: PageQuery): Page<TimelineItem> {
  const page = paged<TimelineDbRow>(
    db,
    p,
    `WITH bounds AS (
        SELECT uuid, ts, source, text, agent_id, LEAD(ts) OVER (ORDER BY ts, uuid) AS next_ts
        FROM prompts WHERE session_id = $id AND agent_id IS NULL
      ), pg AS (SELECT * FROM bounds ORDER BY ts, uuid LIMIT $limit OFFSET $offset)
      SELECT pg.uuid, pg.ts, pg.source, pg.text, pg.agent_id, group_concat(DISTINCT r.model) AS models, ${REQUEST_USAGE}
      FROM pg LEFT JOIN requests r ON r.session_id = $id AND r.ts >= pg.ts AND r.ts < COALESCE(pg.next_ts, '${OPEN_END}')
      GROUP BY pg.uuid ORDER BY pg.ts, pg.uuid`,
    "SELECT COUNT(*) AS n FROM prompts WHERE session_id = $id AND agent_id IS NULL",
    { id: sessionId },
  );
  return { ...page, items: page.items.map((t) => ({ ...t, models: splitModels(t.models) })) };
}

/** Usage per (role, model) in the filter window, most expensive first. */
export function rolesPage(db: Database, f: StatsFilter, p: PageQuery): Page<RoleRow> {
  const rows = db.query<RoleRow, Params>(
    `SELECT ${KEY.role} AS role, r.model AS model, ${USAGE}, ${REROUTED_COUNT} ${spendFrom(db, f)} GROUP BY role, model ORDER BY cost_usd DESC, requests DESC, role, model`,
  ).all(filterParams(f));
  return slicePage(rows, p);
}

/** Raw live-session row before the context window is applied. */
export type LiveDbRow = {
  id: string;
  title: string | null;
  project_cwd: string | null;
  /** The transcript's agent-setting; "manager" or the installed main agent marks a manager. */
  main_agent: string | null;
  last_ts: string;
  model: string;
  context_used: number;
  max_context: number;
  cost_usd: number;
};

/** Sessions active since `cutoff` (newest first, at most `limit`) with their last main-agent request's context size. */
export function liveSessions(db: Database, cutoff: string, limit: number): LiveDbRow[] {
  return db
    .query<LiveDbRow, Params>(
      `WITH recent AS (
          SELECT id, title, project_cwd, main_agent, last_ts FROM sessions WHERE last_ts >= $cutoff ORDER BY last_ts DESC LIMIT $limit
        )
      SELECT recent.id, recent.title, recent.project_cwd, recent.main_agent, recent.last_ts, r.model, ${CONTEXT} AS context_used,
        (SELECT MAX(${CONTEXT}) FROM requests r WHERE r.session_id = recent.id AND r.agent_id IS NULL) AS max_context,
        (SELECT COALESCE(SUM(r.cost_usd), 0) FROM requests r WHERE r.session_id = recent.id) AS cost_usd
      FROM recent JOIN requests r ON r.message_id = (SELECT m.message_id FROM requests m
        WHERE m.session_id = recent.id AND m.agent_id IS NULL ORDER BY m.ts DESC, m.message_id DESC LIMIT 1)
      ORDER BY recent.last_ts DESC`,
    )
    .all({ cutoff, limit });
}

/** What the sessions table knows about one outside session, however old; `today_usd` is its spend since `since` (workers included). */
export type KnownSession = { id: string; title: string | null; project_cwd: string | null; main_agent: string | null; last_ts: string | null; today_usd: number };

/** One row per known id of `ids`; unknown ids are left out. Covers outside sessions the live window misses (idle for a while). */
export function knownSessions(db: Database, ids: readonly string[], since: string): KnownSession[] {
  if (ids.length === 0) return [];
  return db
    .query<KnownSession, { ids: string; since: string }>(
      `SELECT s.id, s.title, s.project_cwd, s.main_agent, s.last_ts,
        COALESCE((SELECT SUM(r.cost_usd) FROM requests r WHERE r.session_id = s.id AND r.ts >= $since), 0) AS today_usd
      FROM sessions s WHERE s.id IN (SELECT value FROM json_each($ids))`,
    )
    .all({ ids: JSON.stringify(ids), since });
}
