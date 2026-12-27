import type { Database } from "bun:sqlite";
import { HOST_FILER } from "../tasks/tasks.autofile.ts";
import { holdOf } from "../tasks/tasks.decide.ts";
import { getTask, listHistory, runsOf, subtasksOf } from "../tasks/tasks.store.ts";
import { isMaterial, OPEN_STATUSES, workerKeyOf, type Task, type TaskHistory, type TaskRun } from "../tasks/tasks.types.ts";
import { roleStats, STATS_WINDOW_MS } from "../workers/workers.stats.ts";
import { buildJourney } from "./journey.build.ts";
import { costRefsOf } from "./journey.cost.ts";
import { JOURNEYS_OPEN_MAX, JOURNEYS_SCAN_MAX, type Journey, type RoleTime } from "./journey.types.ts";
import type { WorkView } from "./work.state.ts";

// The host side of the journey card: reads tasks.db for one manager's owner requests and builds a Journey for each (no model tokens).

/** Measured run times are reused this long. */
export const TIMES_CACHE_MS = 10 * 60_000;
/** Steps taken from one request. */
const STEPS_MAX = 20;
/** Outcomes that say how long a run really took (a stopped or failed run says nothing). */
const TIMED_OUTCOMES = ["verified", "unverified", "partial"];

const cache = new WeakMap<Database, { at: number; times: Map<string, RoleTime> }>();

/** Median and p90 of finished runs per role over the last 14 days: one query, cached TIMES_CACHE_MS per database. */
export function roleTimes(db: Database, now: number): Map<string, RoleTime> {
  const hit = cache.get(db);
  if (hit && now - hit.at < TIMES_CACHE_MS) return hit.times;
  const rows = db.query<{ role: string; ms: number }, (string | number)[]>(
    `SELECT role, ended_at - started_at AS ms FROM task_runs WHERE ended_at IS NOT NULL AND ended_at > started_at AND ended_at > ? AND outcome IN (${TIMED_OUTCOMES.map(() => "?").join(",")})`,
  ).all(now - STATS_WINDOW_MS, ...TIMED_OUTCOMES);
  const byRole = new Map<string, number[]>();
  for (const r of rows) byRole.set(r.role, [...(byRole.get(r.role) ?? []), r.ms]);
  const times = new Map(roleStats(byRole).map((s): [string, RoleTime] => [s.role, { runs: s.runs, medianMs: s.medianMs, p90Ms: s.p90Ms }]));
  cache.set(db, { at: now, times });
  return times;
}

/**
 * The manager's open owner requests (filed from the owner's own words, source "owner"), newest first, up to JOURNEYS_SCAN_MAX:
 * the caller drops the ones whose work is already finished, so a stale request left open does not take a slot.
 */
function requestsOf(db: Database, managerId: string): Task[] {
  return db.query<{ id: number }, (string | number)[]>(
    `SELECT id FROM tasks WHERE manager_id = ? AND kind = 'request' AND source = 'owner' AND status IN (${OPEN_STATUSES.map(() => "?").join(",")}) ORDER BY id DESC LIMIT ?`,
  ).all(managerId, ...OPEN_STATUSES, JOURNEYS_SCAN_MAX).map((r) => getTask(db, r.id)!);
}

/** The manager's open filed questions (`owner_questions`) at `now`, oldest first, less those he put off or dismissed: nothing waits on him for them until they are back. */
export const openAsks = (db: Database, managerId: string, now: number): { taskId: number | null; text: string }[] =>
  db.query<{ taskId: number | null; text: string }, [string, number]>(`SELECT task_id AS taskId, text FROM owner_questions q WHERE state = 'open' AND manager_id = ?
    AND NOT EXISTS (SELECT 1 FROM needs_snooze s WHERE s.key = 'question:' || q.id AND s.until > ?) ORDER BY asked_at, id`).all(managerId, now);

/** The task the owner's last filed message went to: what the chat's open turn works on. What the host filed says nothing about that. */
const lastFiledTask = (db: Database, managerId: string): number | null =>
  db.query<{ taskId: number }, [string]>(`SELECT task_id AS taskId FROM task_inbox WHERE manager_id = ? AND state IN ('filed','merged') AND task_id IS NOT NULL AND COALESCE(filed_by, '') <> '${HOST_FILER}' ORDER BY at DESC, id DESC LIMIT 1`).get(managerId)?.taskId ?? null;

/** What the chat itself does now, gathered by the board. */
export interface JourneyChat {
  view: WorkView;
  turnOpen: boolean;
  /** Pending approvals: the tool, and the agent id and run key of the helper that asked (none: the chat itself). */
  approvals: { tool: string; agentId?: string; runKey?: string }[];
  /** The Claude sessions whose turns are this chat's; absent: the manager's own id. */
  sessions?: string[];
}

/** Reads what a request's state is built from; the chat's questions and its current request are read once for all of them. */
export function requestReader(db: Database, managerId: string, chat: JourneyChat, now: number) {
  const asks = openAsks(db, managerId, now);
  const currentTask = chat.turnOpen ? lastFiledTask(db, managerId) : null;
  return (request: Task) => {
    const steps = subtasksOf(db, request.id).filter((t) => !isMaterial(t)).slice(0, STEPS_MAX);
    const runs = new Map<number, TaskRun[]>([request, ...steps].map((t) => [t.id, runsOf(db, t.id)]));
    const own = [...runs.values()].flat();
    // A helper asks from the run it is on now, not from one it ended before it was given another task.
    const working = own.filter((r) => r.endedAt === null);
    const approvals = chat.approvals.filter((a) => working.some((r) => (!!a.agentId && r.agentId === a.agentId) || workerKeyOf(r.runKey) === a.runKey)).map((a) => a.tool);
    return {
      request, steps, runs, approvals, chat: chat.view,
      asks: asks.filter((a) => a.taskId !== null && runs.has(a.taskId)).map((a) => a.text), current: currentTask !== null && runs.has(currentTask),
    };
  };
}

/** Reads one list of the board by its key: nothing for an empty one, or (`failed` told) when its read throws, so the others still come. */
export const partReader = (failed: (key: string, err: unknown) => void) => <K extends string, T>(key: K, read: () => T[]): { [P in K]?: T[] } => {
  try {
    const rows = read();
    return (rows.length ? { [key]: rows } : {}) as { [P in K]?: T[] };
  } catch (err) {
    failed(key, err);
    return {};
  }
};

/** The journeys of one manager's live owner requests (≤ JOURNEYS_OPEN_MAX): a request whose steps are all done, or that is closed, is left out. */
export function buildJourneys(db: Database, managerId: string, now: number, chat: JourneyChat, log?: (line: string) => void): Journey[] {
  const shown = requestsOf(db, managerId);
  if (!shown.length) return [];
  const times = roleTimes(db, now);
  const read = requestReader(db, managerId, chat, now);
  return shown.map((request) => {
    const rows = read(request);
    const history = new Map<number, TaskHistory[]>([...rows.runs.keys()].map((id) => [id, listHistory(db, id).items]));
    return { request, journey: buildJourney({ ...rows, now, history, times }) };
  }).filter(({ journey: j }) => j.state !== "done" && (j.waiting.length > 0 || j.total === 0 || j.done < j.total)).slice(0, JOURNEYS_OPEN_MAX).map(({ request, journey }) => {
    const costRefs = costRefsOf(db, managerId, chat.sessions ?? [managerId], request, log);
    // Only a backlog task can be held, so the others cost no query.
    const hold = request.status === "backlog" ? holdOf(db, request.id) : null;
    return { ...journey, ...(hold ? { held: { until: hold.until } } : {}), ...(costRefs ? { costRefs } : {}) };
  });
}
