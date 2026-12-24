import type { Database } from "bun:sqlite";
import type { WorkCounts } from "../work/work.types.ts";

// The Activity page's "Work": who did what per day, from `requests` (cost, time) and `tool_calls` (what was used). Both
// queries stay inside one day window on requests_ts; cost is summed on requests alone, so calls never multiply it.
// `tc.*` on purpose: the `detail` and `failed` columns show up here as soon as the schema has them.

/** A tool_calls row; `detail` and `failed` are absent on a schema without them. */
export interface CallRow {
  tool_use_id: string; session_id: string; agent_id: string | null; ts: string; name: string; subagent_type: string | null;
  detail?: string | null; failed?: number | null;
}

/** One helper's day, or one manager's (or lone chat's) own day. */
export interface WorkGroup {
  key: string; day: string; sessionId: string; agentId: string | null; managerId?: string; firstAt: string; at: string;
  costUsd: number | null; counts: WorkCounts; failed: number;
}

const COMMANDS = new Set(["Bash", "PowerShell", "Monitor"]);
const FILES = new Set(["Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep"]);
const WEB = new Set(["WebFetch", "WebSearch"]);
const HELPERS = new Set(["Agent", "Task"]);

const countOf = (name: string): keyof WorkCounts =>
  COMMANDS.has(name) ? "commands" : FILES.has(name) ? "files" : WEB.has(name) ? "web" : HELPERS.has(name) ? "helpers" : "other";

/** The local day of an ISO time, `YYYY-MM-DD`. */
export function dayOf(ts: string): string {
  const d = new Date(ts);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** The ISO bounds [from, to) of a local day. */
export function dayWindow(day: string): [string, string] {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return [new Date(y, m - 1, d).toISOString(), new Date(y, m - 1, d + 1).toISOString()];
}

/** The newest request time before `before` (any time when undefined), or null. */
export function newestRequest(db: Database, before?: string): string | null {
  return db.query<{ ts: string | null }, [string]>("SELECT MAX(ts) AS ts FROM requests WHERE ts < ?").get(before ?? "9999")!.ts;
}

export const USAGE_SQL = `SELECT session_id, agent_id, SUM(cost_usd) AS cost, MIN(ts) AS firstAt, MAX(ts) AS at
  FROM requests WHERE ts >= ? AND ts < ? GROUP BY session_id, agent_id`;
export const CALLS_SQL = `SELECT tc.* FROM requests r JOIN tool_calls tc ON tc.message_id = r.message_id WHERE r.ts >= ? AND r.ts < ?`;

/** The manager a session belonged to at `at`. */
export type ManagerOf = (sessionId: string, at: string) => string | undefined;

/** Every group of one day, newest activity first. A manager's sessions of the day are one group. */
export function workGroups(db: Database, day: string, managerOf: ManagerOf): WorkGroup[] {
  const window = dayWindow(day);
  const groups = new Map<string, WorkGroup>();
  const bySource = new Map<string, WorkGroup>();
  const usage = db.query<{ session_id: string; agent_id: string | null; cost: number | null; firstAt: string; at: string }, [string, string]>(USAGE_SQL).all(...window);
  for (const u of usage) {
    const managerId = managerOf(u.session_id, u.at);
    const key = u.agent_id ? `a:${u.agent_id}` : managerId ? `m:${managerId}` : `s:${u.session_id}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, day, sessionId: u.session_id, agentId: u.agent_id, managerId, firstAt: u.firstAt, at: u.at, costUsd: null, failed: 0,
        counts: { commands: 0, files: 0, web: 0, helpers: 0, other: 0 } };
      groups.set(key, g);
    }
    if (u.cost !== null) g.costUsd = (g.costUsd ?? 0) + u.cost;
    if (u.firstAt < g.firstAt) g.firstAt = u.firstAt;
    if (u.at > g.at) Object.assign(g, { at: u.at, sessionId: u.session_id });
    bySource.set(`${u.session_id}|${u.agent_id ?? ""}`, g);
  }
  for (const c of db.query<CallRow, [string, string]>(CALLS_SQL).all(...window)) {
    const g = bySource.get(`${c.session_id}|${c.agent_id ?? ""}`);
    if (!g) continue;
    g.counts[countOf(c.name)]++;
    if (c.failed) g.failed++;
  }
  return [...groups.values()].sort((a, b) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key));
}

const marks = (ids: readonly string[]) => ids.map(() => "?").join(",");

export interface SessionInfo { id: string; title: string | null; project_cwd: string | null; main_agent: string | null }
export function sessionInfo(db: Database, ids: readonly string[]): Map<string, SessionInfo> {
  if (!ids.length) return new Map();
  return new Map(db.query<SessionInfo, string[]>(`SELECT id, title, project_cwd, main_agent FROM sessions WHERE id IN (${marks(ids)})`).all(...ids).map((s) => [s.id, s]));
}

export interface AgentInfo { id: string; agent_type: string | null; description: string | null }
export function agentInfo(db: Database, ids: readonly string[]): Map<string, AgentInfo> {
  if (!ids.length) return new Map();
  return new Map(db.query<AgentInfo, string[]>(`SELECT id, agent_type, description FROM agents WHERE id IN (${marks(ids)})`).all(...ids).map((a) => [a.id, a]));
}

export interface StepQuery { sessionIds: readonly string[]; agentId: string | null; day: string; before?: { ts: string; id: string }; limit: number }

/** The calls of one group's day, newest first; `agentId` null = the sessions' own calls, not a helper's. */
export function stepRows(db: Database, q: StepQuery): CallRow[] {
  const agent = q.agentId === null ? "r.agent_id IS NULL" : "r.agent_id = ?";
  const keyset = q.before ? "AND (tc.ts < ? OR (tc.ts = ? AND tc.tool_use_id < ?))" : "";
  return db.query<CallRow, (string | number)[]>(`SELECT tc.* FROM requests r JOIN tool_calls tc ON tc.message_id = r.message_id
    WHERE r.session_id IN (${marks(q.sessionIds)}) AND r.ts >= ? AND r.ts < ? AND ${agent} ${keyset}
    ORDER BY tc.ts DESC, tc.tool_use_id DESC LIMIT ?`).all(
    ...q.sessionIds, ...dayWindow(q.day), ...(q.agentId === null ? [] : [q.agentId]), ...(q.before ? [q.before.ts, q.before.ts, q.before.id] : []), q.limit,
  );
}
