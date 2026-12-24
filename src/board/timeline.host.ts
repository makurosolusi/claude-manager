import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import type { ProjectPlace } from "../tasks/requests.types.ts";
import { getTask } from "../tasks/tasks.store.ts";
import { isOpen, type TaskStatus } from "../tasks/tasks.types.ts";
import {
  TIMELINE_DAYS_MAX, TIMELINE_FILTERS, TIMELINE_OPEN_MAX, TIMELINE_PAGE, TIMELINE_STEPS_MAX,
  type TimelineBar, type TimelineFilter, type TimelineKind, type TimelinePage, type TimelinePiece, type TimelineProject, type TimelineRow, type TimelineState,
} from "../tasks/timeline.types.ts";
import { plain } from "./journey.build.ts";
import { projectScopes } from "./project.scope.ts";
import { OWNER_REQUEST, reading, type ChatOf } from "./requests.host.ts";
import { buildTimeline, type TimelineHistoryInput, type TimelineQuestionInput, type TimelineRunInput, type TimelineTaskInput } from "./timeline.build.ts";

// The timeline of requests and tasks (docs/plans/journey-pages-build.md): one project's rows with their whole life, and one
// summary line per project. Reads only.

const DAY_MS = 86_400_000;

const ROWS: Record<TimelineKind, string> = {
  requests: OWNER_REQUEST,
  tasks: "parent_id IS NULL AND (kind IS NULL OR kind NOT IN ('research','plan'))",
};
const CLOSED = "status IN ('done','cancelled')";
const CLOSED_AT = "COALESCE(done_at, updated_at)";
const PICKED: Record<TimelineFilter, string> = { open: `NOT ${CLOSED}`, done: "status = 'done'", cancelled: "status = 'cancelled'" };
/** Matches a column against ids or keys bound as one JSON array. */
const IN_LIST = "IN (SELECT value FROM json_each(?))";
const FIRST_MESSAGES = `SELECT task_id AS id, project, MIN(at) AS at FROM task_inbox
  WHERE project ${IN_LIST} AND task_id IS NOT NULL AND state IN ('filed','merged')`;
const TASK_FIELDS = `id, parent_id AS parentId, manager_id AS managerId, title, status, assignee_name AS assigneeName,
  created_at AS createdAt, ${CLOSED_AT} AS closedAt`;

/** The batched reads of one page, each bound to one JSON array of task ids (the last: of project keys). */
export const TIMELINE_SQL = {
  history: `SELECT task_id AS taskId, at, kind, field, old, new, why, ref FROM task_history WHERE task_id ${IN_LIST} ORDER BY task_id, id`,
  runs: `SELECT task_id AS taskId, started_at AS startedAt, ended_at AS endedAt FROM task_runs WHERE task_id ${IN_LIST}`,
  questions: `SELECT task_id AS taskId, asked_at AS askedAt, closed_at AS closedAt FROM owner_questions WHERE task_id ${IN_LIST}`,
  // CROSS JOIN keeps the tasks outermost, so history is searched by task and never scanned.
  knownFrom: `SELECT MIN(h.at) AS at FROM tasks t CROSS JOIN task_history h ON h.task_id = t.id WHERE t.project ${IN_LIST}`,
};

interface Stored {
  id: number; parentId: number | null; managerId: string | null; title: string; status: TaskStatus; assigneeName: string | null;
  createdAt: number; closedAt: number;
}
type StoredRow = Stored & { owner: number; closed: number };

function rangeOf(a: { kind?: unknown; from?: unknown; to?: unknown }): { kind: TimelineKind; from: number; to: number } {
  const { kind, from, to } = a;
  if (kind !== "requests" && kind !== "tasks") throw new CliError("kind must be requests or tasks");
  if (!Number.isFinite(from) || !Number.isFinite(to) || (from as number) >= (to as number)) throw new CliError("from and to must be times with from before to");
  // One day of slack: a range of whole local days is longer when a clock change falls in it.
  if ((to as number) - (from as number) > (TIMELINE_DAYS_MAX + 1) * DAY_MS) throw new CliError(`the range must be at most ${TIMELINE_DAYS_MAX} days`);
  return { kind, from: from as number, to: to as number };
}

function grouped<T extends { taskId: number }>(db: Database, sql: string, ids: string): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const r of db.query<T, [string]>(sql).all(ids)) {
    const hit = out.get(r.taskId);
    if (hit) hit.push(r);
    else out.set(r.taskId, [r]);
  }
  return out;
}

/** A state for a task that no reader speaks for: its status once closed, else what its open piece says. */
const stateOf = (t: Stored, pieces: TimelinePiece[]): TimelineState => {
  if (!isOpen(t.status)) return t.status === "done" ? "done" : "cancelled";
  const last = pieces.at(-1);
  return last?.to === null ? last.state : "unknown";
};

const barOf = (t: Stored, state: TimelineState, askedAt: number, life: Pick<TimelineBar, "pieces" | "marks">): TimelineBar => ({
  id: t.id, title: plain(t.title), state, status: t.status, askedAt, closedAt: isOpen(t.status) ? null : t.closedAt,
  pieces: life.pieces, marks: life.marks,
});

function rowsOf(db: Database, chatOf: ChatOf, now: number, page: StoredRow[], projects: string): TimelineRow[] {
  const rowIds = JSON.stringify(page.map((t) => t.id));
  const steps = db.query<Stored, [string]>(`SELECT ${TASK_FIELDS} FROM tasks WHERE parent_id ${IN_LIST} ORDER BY created_at, id`).all(rowIds);
  const ids = JSON.stringify([...page, ...steps].map((t) => t.id));
  const history = grouped<TimelineHistoryInput & { taskId: number }>(db, TIMELINE_SQL.history, ids);
  const runs = grouped<TimelineRunInput & { taskId: number }>(db, TIMELINE_SQL.runs, ids);
  const questions = grouped<TimelineQuestionInput & { taskId: number }>(db, TIMELINE_SQL.questions, ids);
  const first = new Map(db.query<{ id: number; at: number }, [string, string]>(`${FIRST_MESSAGES} AND task_id ${IN_LIST} GROUP BY task_id`)
    .all(projects, rowIds).map((r) => [r.id, r.at]));
  const under = Map.groupBy(steps, (s) => s.parentId!);
  const read = reading(db, chatOf, now);
  const input = (t: Stored): TimelineTaskInput => ({
    id: t.id, createdAt: t.createdAt, closedAt: isOpen(t.status) ? null : t.closedAt, assigneeName: t.assigneeName, status: t.status,
    history: history.get(t.id) ?? [], runs: runs.get(t.id) ?? [], questions: questions.get(t.id) ?? [],
  });
  return page.map((t): TimelineRow => {
    const mine = under.get(t.id) ?? [];
    const request = t.owner === 1;
    // The word of the request's card; no reader says since when.
    const card = !request ? undefined : isOpen(t.status) ? read(getTask(db, t.id)!, true).state : stateOf(t, []);
    const built = buildTimeline({
      ...input(t), request, steps: mine.map(input), firstMessageAt: first.get(t.id) ?? null, now,
      ...(card ? { current: { state: card, since: null } } : {}),
    });
    return {
      ...barOf(t, card ?? stateOf(t, built.pieces), first.get(t.id) ?? t.createdAt, built),
      managerId: t.managerId,
      ...(t.managerId && chatOf(t.managerId) !== null ? { chatOpen: true as const } : {}),
      steps: mine.slice(0, TIMELINE_STEPS_MAX).map((s, i) => barOf(s, stateOf(s, built.steps[i]!.pieces), s.createdAt, built.steps[i]!)),
      moreSteps: Math.max(0, mine.length - TIMELINE_STEPS_MAX),
    };
  });
}

/**
 * `tasks.timeline`: the rows of one project that lived in the range, open ones first, then newest first; `state` narrows the rows,
 * `cursor` is the `next` of the previous page. Without a cursor the page holds every open row, up to TIMELINE_OPEN_MAX.
 */
export function timelinePage(
  db: Database, chatOf: ChatOf, a: { project?: unknown; kind?: unknown; from?: unknown; to?: unknown; cursor?: unknown; state?: unknown }, now: number,
): TimelinePage {
  const { project } = a;
  const state = TIMELINE_FILTERS.find((s) => s === a.state);
  if (a.state !== undefined && !state) throw new CliError("state must be open, done or cancelled");
  if (typeof project !== "string" || !project) throw new CliError("project must be set");
  const { kind, from, to } = rangeOf(a);
  const cursor = a.cursor === undefined ? null : typeof a.cursor === "string" ? /^([01]):(\d{1,16})$/.exec(a.cursor) : null;
  if (a.cursor !== undefined && !cursor) throw new CliError("cursor must be the next value of the previous page");
  const scope = projectScopes(db, { project }, [])[0];
  const place: ProjectPlace = scope?.place ?? { root: project, name: project };
  const projects = JSON.stringify(scope?.keys ?? []);
  const [after, afterId] = cursor ? [Number(cursor[1]), Number(cursor[2])] : [-1, 0];
  const lived = `project ${IN_LIST} AND ${ROWS[kind]} AND created_at < ? AND (NOT ${CLOSED} OR ${CLOSED_AT} > ?)`;
  const counts = db.query<TimelinePage["counts"], [string, number, number]>(
    `SELECT COUNT(*) FILTER (WHERE ${PICKED.open}) AS open, COUNT(*) FILTER (WHERE ${PICKED.done}) AS done,
       COUNT(*) FILTER (WHERE ${PICKED.cancelled}) AS cancelled FROM tasks WHERE ${lived}`,
  ).get(projects, to, from)!;
  const holdsOpen = !cursor && (!state || state === "open");
  const limit = holdsOpen ? Math.max(TIMELINE_PAGE, Math.min(counts.open, TIMELINE_OPEN_MAX)) : TIMELINE_PAGE;
  const found = db.query<StoredRow, [string, number, number, number, number, number, number]>(
    `SELECT ${TASK_FIELDS}, (${OWNER_REQUEST}) AS owner, (${CLOSED}) AS closed FROM tasks
      WHERE ${lived}${state ? ` AND ${PICKED[state]}` : ""}
        AND ((${CLOSED}) > ? OR ((${CLOSED}) = ? AND id < ?))
      ORDER BY closed, id DESC LIMIT ?`,
  ).all(projects, to, from, after, after, afterId, limit + 1);
  const page = found.slice(0, limit);
  const last = page.at(-1);
  return {
    place,
    rows: rowsOf(db, chatOf, now, page, projects),
    next: found.length > limit && last ? `${last.closed}:${last.id}` : null,
    counts,
    knownFrom: db.query<{ at: number | null }, [string]>(TIMELINE_SQL.knownFrom).get(projects)!.at,
  };
}

/** `tasks.timeline.projects`: what each visible project was asked and finished in the range and has open now; the latest active first. */
export function timelineProjects(
  db: Database, a: { kind?: unknown; from?: unknown; to?: unknown }, hidden: readonly string[],
): { projects: TimelineProject[] } {
  const { kind, from, to } = rangeOf(a);
  const scopes = projectScopes(db, { all: true }, hidden);
  const keys = JSON.stringify(scopes.flatMap((s) => s.keys));
  const counts = db.query<{ project: string; asked: number; finished: number; open: number; active: number | null }, [string, string, number, number, number, number]>(
    `WITH first AS (${FIRST_MESSAGES} GROUP BY task_id),
     rows AS (
       SELECT t.project, COALESCE(first.at, t.created_at) AS asked, CASE WHEN t.status = 'done' THEN COALESCE(t.done_at, t.updated_at) END AS finished,
         NOT ${CLOSED} AS open
       FROM (SELECT * FROM tasks WHERE project ${IN_LIST} AND ${ROWS[kind]}) t LEFT JOIN first ON first.id = t.id
     ),
     inside AS (
       SELECT project, open, CASE WHEN asked >= ?3 AND asked < ?4 THEN asked END AS asked,
         CASE WHEN finished >= ?5 AND finished < ?6 THEN finished END AS finished
       FROM rows
     )
     SELECT project, COUNT(asked) AS asked, COUNT(finished) AS finished, SUM(open) AS open,
       MAX(MAX(COALESCE(asked, 0), COALESCE(finished, 0))) AS active
     FROM inside GROUP BY project`,
  ).all(keys, keys, from, to, from, to);
  const byKey = new Map(counts.map((c) => [c.project, c]));
  const projects = scopes.map(({ keys: own, place }) => {
    const sum = { place, asked: 0, finished: 0, open: 0, active: 0 };
    for (const c of own.flatMap((k) => byKey.get(k) ?? [])) {
      sum.asked += c.asked;
      sum.finished += c.finished;
      sum.open += c.open;
      sum.active = Math.max(sum.active, c.active ?? 0);
    }
    return sum;
  }).filter((p) => p.asked || p.finished || p.open)
    .sort((x, y) => y.active - x.active || x.place.name.localeCompare(y.place.name));
  return { projects: projects.map(({ active: _, ...p }) => p) };
}

/** The handlers of both reads; 404 while the task system is off. */
export function timelineHandlers(db: Database | null, chatOf: ChatOf, now: () => number, hidden: () => readonly string[] = () => loadConfigSync().hiddenProjects ?? []) {
  const open = (): Database => {
    if (!db) throw new CliError("the task system is off", 1, "not_found");
    return db;
  };
  return {
    "tasks.timeline": async (a?: Parameters<typeof timelinePage>[2]) => timelinePage(open(), chatOf, a ?? {}, now()),
    "tasks.timeline.projects": async (a?: Parameters<typeof timelineProjects>[1]) => timelineProjects(open(), a ?? {}, hidden()),
  };
}
