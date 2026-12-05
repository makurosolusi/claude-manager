import type { Database } from "bun:sqlite";
import type { AgentNode, Page, ProjectUsageRow, RoleRow, SessionRow, TimelineItem } from "../server/dashboard.types.ts";
import { filterParams, KEY, REROUTED_COUNT, WHERE, type Params, type StatsFilter } from "./stats.repository.ts";

/** Page window: 1-based page number and its size. */
export type PageQuery = { page: number; pageSize: number };

/** Aggregate columns shared by every usage query; tolerate LEFT-joined rows with no requests. */
export const USAGE = `COUNT(r.message_id) AS requests, COALESCE(SUM(r.input), 0) AS input,
  COALESCE(SUM(r.cache_5m + r.cache_1h), 0) AS cache_write, COALESCE(SUM(r.cache_read), 0) AS cache_read,
  COALESCE(SUM(r.output), 0) AS output, COALESCE(SUM(r.cost_usd), 0) AS cost_usd,
  COALESCE(SUM(r.message_id IS NOT NULL AND r.cost_usd IS NULL), 0) AS unpriced`;

const CONTEXT = "r.input + r.cache_read + r.cache_5m + r.cache_1h";
const FROM_REQUESTS = "FROM requests r LEFT JOIN agents a ON a.id = r.agent_id LEFT JOIN sessions s ON s.id = r.session_id";
/** Session rows with whole-session totals; append a WHERE and `GROUP BY s.id`. */
export const SESSION_GROUPED = `SELECT s.id, s.title, s.project_cwd, s.git_branch, s.main_agent, s.first_ts, s.last_ts,
  (SELECT COUNT(*) FROM agents ag WHERE ag.session_id = s.id) AS agents, COUNT(DISTINCT r.model) AS models, ${USAGE}, ${REROUTED_COUNT}
  FROM sessions s LEFT JOIN requests r ON r.session_id = s.id`;
// Most main-agent requests wins; sessions with no main requests fall back to the most requests overall.
export const primaryModel = (idCol: string) => `(SELECT m.model FROM requests m WHERE m.session_id = ${idCol} GROUP BY m.model
  ORDER BY SUM(m.agent_id IS NULL) DESC, COUNT(*) DESC, m.model LIMIT 1)`;
const MAIN_MODEL = `${primaryModel("pg.id")} AS model`;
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

// A project is hidden when it equals a hidden entry or lies under one. substr/length compare literally, so `%` and `_` in a path are never wildcards.
// Windows folders also nest with `\` (isHidden in projects.hidden.ts); on Unix a `\` is part of a name.
const UNDER_HIDDEN = (sep: string) => `substr(${KEY.project}, 1, length(h.value) + 1) = h.value || '${sep}'`;
const IS_HIDDEN = `EXISTS (SELECT 1 FROM json_each($hidden) h WHERE ${KEY.project} = h.value OR ${UNDER_HIDDEN("/")}${process.platform === "win32" ? ` OR ${UNDER_HIDDEN("\\")}` : ""})`;
// The hidden test sits in HAVING over `GROUP BY project`, so it runs once per project, not once per request row.
const MODE_CLAUSE: Record<HiddenMode, string> = { exclude: `HAVING NOT ${IS_HIDDEN}`, only: `HAVING ${IS_HIDDEN}`, include: "" };
/** One row per project in the filter window that passes `having`; the base of the count queries. */
const PROJECT_KEYS = (having: string) => `SELECT 1 ${FROM_REQUESTS} WHERE ${WHERE} GROUP BY ${KEY.project} ${having}`;

/** Usage per project in the filter window, most expensive first; `hidden` lists the hidden cwds, `mode` filters items and total, `hidden_count` ignores the mode. */
export function projectsPage(db: Database, f: StatsFilter, p: PageQuery, hidden: readonly string[] = [], mode: HiddenMode = "exclude"): Page<ProjectUsageRow> & { hidden_count: number } {
  const params = { ...filterParams(f), hidden: JSON.stringify(hidden) };
  const page = paged<Omit<ProjectUsageRow, "hidden"> & { hidden: number }>(
    db,
    p,
    `SELECT ${KEY.project} AS project, ${IS_HIDDEN} AS hidden, COUNT(DISTINCT r.session_id) AS sessions, MAX(r.ts) AS last_ts, ${USAGE}
      ${FROM_REQUESTS} WHERE ${WHERE} GROUP BY project ${MODE_CLAUSE[mode]} ORDER BY cost_usd DESC, requests DESC, project LIMIT $limit OFFSET $offset`,
    `SELECT COUNT(*) AS n FROM (${PROJECT_KEYS(MODE_CLAUSE[mode])})`,
    params,
  );
  const hiddenCount = db.query<{ n: number }, Params>(`SELECT COUNT(*) AS n FROM (${PROJECT_KEYS(MODE_CLAUSE.only)})`).get(params)!.n;
  return { ...page, items: page.items.map((r) => ({ ...r, hidden: r.hidden === 1 })), hidden_count: hiddenCount };
}

/** One session with whole-session totals (main agent + subagents), or undefined. */
export function sessionById(db: Database, id: string): SessionRow | undefined {
  return db.query<SessionRow, Params>(withModel(`${SESSION_GROUPED} WHERE s.id = $id GROUP BY s.id`, "pg.id")).get({ id }) ?? undefined;
}

type AgentDbRow = Omit<AgentNode, "models"> & { models: string | null };

/** A session's subagents with their own totals; parent is the agent that issued the spawning tool call (NULL = main). */
export function sessionAgents(db: Database, sessionId: string): AgentNode[] {
  return db
    .query<AgentDbRow, Params>(
      `SELECT a.id, tc.agent_id AS parent_agent_id, a.agent_type, a.description, a.spawn_depth, MIN(r.ts) AS first_ts,
        group_concat(DISTINCT r.model) AS models, ${USAGE}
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
      SELECT pg.uuid, pg.ts, pg.source, pg.text, pg.agent_id, group_concat(DISTINCT r.model) AS models, ${USAGE}
      FROM pg LEFT JOIN requests r ON r.session_id = $id AND r.ts >= pg.ts AND (pg.next_ts IS NULL OR r.ts < pg.next_ts)
      GROUP BY pg.uuid ORDER BY pg.ts, pg.uuid`,
    "SELECT COUNT(*) AS n FROM prompts WHERE session_id = $id AND agent_id IS NULL",
    { id: sessionId },
  );
  return { ...page, items: page.items.map((t) => ({ ...t, models: splitModels(t.models) })) };
}

/** Usage per (role, model) in the filter window, most expensive first. */
export function rolesPage(db: Database, f: StatsFilter, p: PageQuery): Page<RoleRow> {
  const grouped = `SELECT ${KEY.role} AS role, r.model AS model, ${USAGE}, ${REROUTED_COUNT} ${FROM_REQUESTS} WHERE ${WHERE} GROUP BY role, model`;
  return paged<RoleRow>(
    db,
    p,
    `${grouped} ORDER BY cost_usd DESC, requests DESC, role, model LIMIT $limit OFFSET $offset`,
    `SELECT COUNT(*) AS n FROM (${grouped})`,
    filterParams(f),
  );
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
        ), main AS (
          SELECT r.session_id, r.model, ${CONTEXT} AS used, MAX(${CONTEXT}) OVER (PARTITION BY r.session_id) AS max_used,
            ROW_NUMBER() OVER (PARTITION BY r.session_id ORDER BY r.ts DESC, r.message_id DESC) AS rn
          FROM requests r JOIN recent ON recent.id = r.session_id WHERE r.agent_id IS NULL
        ), cost AS (
          SELECT r.session_id, COALESCE(SUM(r.cost_usd), 0) AS cost_usd FROM requests r JOIN recent ON recent.id = r.session_id
          GROUP BY r.session_id
        )
      SELECT recent.id, recent.title, recent.project_cwd, recent.main_agent, recent.last_ts, main.model, main.used AS context_used,
        main.max_used AS max_context, cost.cost_usd
      FROM recent JOIN main ON main.session_id = recent.id AND main.rn = 1 JOIN cost ON cost.session_id = recent.id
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
