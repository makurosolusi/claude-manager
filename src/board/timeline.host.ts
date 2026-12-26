import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import type { ProjectPlace } from "../tasks/requests.types.ts";
import { matchesSearch, searchWords } from "../tasks/search.match.ts";
import { getTask } from "../tasks/tasks.store.ts";
import { isOpen, type RunOutcome, type TaskStatus } from "../tasks/tasks.types.ts";
import {
  TIMELINE_DAYS_MAX, TIMELINE_FILTERS, TIMELINE_OPEN_MAX, TIMELINE_PAGE, TIMELINE_STEPS_MAX,
  type TimelineBar, type TimelineFilter, type TimelineKind, type TimelinePage, type TimelinePiece, type TimelineProject, type TimelineRow, type TimelineState,
} from "../tasks/timeline.types.ts";
import { plain } from "./journey.build.ts";
import { projectScopes } from "./project.scope.ts";
import { OWNER_REQUEST, reading, requestTexts, type ChatOf } from "./requests.host.ts";
import { buildTimeline, type TimelineHistoryInput, type TimelineQuestionInput, type TimelineRunInput, type TimelineTaskInput } from "./timeline.build.ts";

// The timeline of requests and tasks (docs/plans/journey-pages-build.md): one project's rows with their whole life, and one
// summary line per project. Reads only.

const DAY_MS = 86_400_000;

const ROWS: Record<TimelineKind, string> = {
  requests: OWNER_REQUEST,
  tasks: "parent_id IS NULL AND (kind IS NULL OR kind NOT IN ('research','plan'))",
};
const CLOSED = "status IN ('done','cancelled')";
/** A cancelled task's `updated_at` moves with every later edit, so its cancel time comes from the history. Only on `tasks` itself. */
const CLOSED_AT = `CASE WHEN status = 'cancelled' THEN COALESCE((SELECT h.at FROM task_history h
  WHERE h.task_id = tasks.id AND h.kind = 'status' AND h.new = 'cancelled' ORDER BY h.id DESC LIMIT 1), updated_at)
  ELSE COALESCE(done_at, updated_at) END`;
/** Existed before `to` and was not closed by `from`: what the range holds, given the two bound parameters. */
const lived = (to: string, from: string): string => `created_at < ${to} AND (NOT ${CLOSED} OR ${CLOSED_AT} > ${from})`;
const PICKED: Record<TimelineFilter, string> = { open: `NOT ${CLOSED}`, done: "status = 'done'", cancelled: "status = 'cancelled'" };
/** Matches a column against ids or keys bound as one JSON array. */
const IN_LIST = "IN (SELECT value FROM json_each(?))";
const FIRST_MESSAGES = `SELECT task_id AS id, project, MIN(at) AS at FROM task_inbox
  WHERE project ${IN_LIST} AND task_id IS NOT NULL AND state IN ('filed','merged')`;
const TASK_FIELDS = `id, parent_id AS parentId, manager_id AS managerId, title, status, assignee_name AS assigneeName,
  assignee_role AS assigneeRole, created_at AS createdAt, ${CLOSED_AT} AS closedAt, unverified`;

/** The batched reads of one page, each bound to one JSON array of task ids (the last: of project keys). */
export const TIMELINE_SQL = {
  history: `SELECT task_id AS taskId, at, kind, field, old, new, why, ref FROM task_history WHERE task_id ${IN_LIST} ORDER BY task_id, id`,
  runs: `SELECT task_id AS taskId, started_at AS startedAt, ended_at AS endedAt, outcome, role FROM task_runs WHERE task_id ${IN_LIST}`,
  closedAt: `SELECT ${CLOSED_AT} AS at FROM tasks WHERE id ${IN_LIST}`,
  questions: `SELECT task_id AS taskId, asked_at AS askedAt, closed_at AS closedAt FROM owner_questions WHERE task_id ${IN_LIST}`,
  // A cancelled (or deleted) task neither waits nor is waited for.
  links: `SELECT l.task_id AS taskId, l.waits_for AS waitsFor, a.status != 'done' AND b.status != 'done' AS pending FROM task_links l
    CROSS JOIN tasks a ON a.id = l.task_id CROSS JOIN tasks b ON b.id = l.waits_for
    WHERE l.task_id ${IN_LIST} AND a.status != 'cancelled' AND b.status != 'cancelled' ORDER BY l.task_id, l.waits_for`,
  // CROSS JOIN keeps the tasks outermost, so history is searched by task and never scanned.
  knownFrom: `SELECT MIN(h.at) AS at FROM tasks t CROSS JOIN task_history h ON h.task_id = t.id WHERE t.project ${IN_LIST}`,
};

interface Stored {
  id: number; parentId: number | null; managerId: string | null; title: string; status: TaskStatus; assigneeName: string | null;
  assigneeRole: string | null; createdAt: number; closedAt: number; unverified: number;
}
type StoredRow = Stored & { owner: number; closed: number };
type StoredRun = TimelineRunInput & { taskId: number; outcome: RunOutcome | null; role: string };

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

/** The role of the newest live run, else of the newest run, else the one the first task is assigned to. */
function roleOf(tasks: Stored[], runs: Map<number, StoredRun[]>): string | null {
  const all = tasks.flatMap((t) => runs.get(t.id) ?? []);
  const live = all.filter((r) => r.endedAt === null);
  const newest = (live.length ? live : all).sort((a, b) => b.startedAt - a.startedAt)[0];
  return newest?.role ?? tasks[0]!.assigneeRole;
}

/** Over every step, sent or not. One step that only repeats the row's title says nothing about how far it is. */
function progressOf(row: Stored, steps: Stored[]): TimelineBar["progress"] {
  const counted = steps.filter((s) => s.status !== "cancelled");
  if (!counted.length || (counted.length === 1 && plain(counted[0]!.title) === plain(row.title))) return undefined;
  return { done: counted.filter((s) => s.status === "done").length, total: counted.length };
}

/** `verified`: a run of the task or of a step under it ended verified, as on the request's card. */
const barOf = (
  t: Stored, state: TimelineState, askedAt: number, life: Pick<TimelineBar, "pieces" | "marks">, verified: boolean, role: string | null,
): TimelineBar => ({
  id: t.id, title: plain(t.title), state, status: t.status, askedAt, closedAt: isOpen(t.status) ? null : t.closedAt,
  pieces: life.pieces, marks: life.marks,
  ...(role ? { who: { role } } : {}),
  ...(!isOpen(t.status) && t.unverified ? { unverified: true as const } : {}),
  ...(state === "done" && !t.unverified && verified ? { checked: true as const } : {}),
});

function rowsOf(db: Database, chatOf: ChatOf, now: number, page: StoredRow[], projects: string): TimelineRow[] {
  const rowIds = JSON.stringify(page.map((t) => t.id));
  const steps = db.query<Stored, [string]>(`SELECT ${TASK_FIELDS} FROM tasks WHERE parent_id ${IN_LIST} ORDER BY created_at, id`).all(rowIds);
  const ids = JSON.stringify([...page, ...steps].map((t) => t.id));
  const history = grouped<TimelineHistoryInput & { taskId: number }>(db, TIMELINE_SQL.history, ids);
  const runs = grouped<StoredRun>(db, TIMELINE_SQL.runs, ids);
  const verified = (t: Stored): boolean => !!runs.get(t.id)?.some((r) => r.outcome === "verified");
  // Many rows share a manager; each chat is asked for once per read.
  const chats = new Map<string, ReturnType<ChatOf>>();
  const chat: ChatOf = (id) => {
    if (!chats.has(id)) chats.set(id, chatOf(id));
    return chats.get(id)!;
  };
  const questions = grouped<TimelineQuestionInput & { taskId: number }>(db, TIMELINE_SQL.questions, ids);
  const first = new Map(db.query<{ id: number; at: number }, [string, string]>(`${FIRST_MESSAGES} AND task_id ${IN_LIST} GROUP BY task_id`)
    .all(projects, rowIds).map((r) => [r.id, r.at]));
  const links = grouped<{ taskId: number; waitsFor: number; pending: number }>(db, TIMELINE_SQL.links, ids);
  const waits = (t: Stored): Pick<TimelineBar, "waitsFor" | "waitingOn"> => {
    const mine = links.get(t.id);
    if (!mine) return {};
    const on = mine.filter((l) => l.pending).map((l) => l.waitsFor);
    return { waitsFor: mine.map((l) => l.waitsFor), ...(on.length ? { waitingOn: on } : {}) };
  };
  const under = Map.groupBy(steps, (s) => s.parentId!);
  const read = reading(db, chat, now);
  const input = (t: Stored): TimelineTaskInput => ({
    id: t.id, createdAt: t.createdAt, closedAt: isOpen(t.status) ? null : t.closedAt, assigneeName: t.assigneeName, status: t.status,
    history: history.get(t.id) ?? [], runs: runs.get(t.id) ?? [], questions: questions.get(t.id) ?? [],
  });
  return page.map((t): TimelineRow => {
    const mine = under.get(t.id) ?? [];
    const request = t.owner === 1;
    // The word of the request's card; no reader says since when.
    const seen = request && isOpen(t.status) ? read(getTask(db, t.id)!, true) : undefined;
    const card = !request ? undefined : seen?.state ?? stateOf(t, []);
    const built = buildTimeline({
      ...input(t), request, steps: mine.map(input), firstMessageAt: first.get(t.id) ?? null, now,
      ...(card ? { current: { state: card, since: null } } : {}),
    });
    const progress = progressOf(t, mine);
    return {
      ...barOf(t, card ?? stateOf(t, built.pieces), first.get(t.id) ?? t.createdAt, built, [t, ...mine].some(verified), roleOf([t, ...mine], runs)),
      ...(progress ? { progress } : {}),
      ...(seen && t.status === "review" ? { yourCheck: seen.yourCheck } : {}),
      ...waits(t),
      managerId: t.managerId,
      ...(t.managerId && chat(t.managerId) !== null ? { chatOpen: true as const } : {}),
      steps: mine.slice(0, TIMELINE_STEPS_MAX).map((s, i) => ({ ...barOf(s, stateOf(s, built.steps[i]!.pieces), s.createdAt, built.steps[i]!, verified(s), roleOf([s], runs)), ...waits(s) })),
      moreSteps: Math.max(0, mine.length - TIMELINE_STEPS_MAX),
    };
  });
}

/** The ids among the rows of `where` that a search keeps, looking where the lists look (requests.host.ts, tasks.store.ts). */
function matching(db: Database, kind: TimelineKind, where: string, binds: [string, number, number], find: readonly string[]): number[] {
  const texts = kind === "requests" ? requestTexts(db, binds[0]) : null;
  return db.query<{ id: number; title: string; label: string | null; body: string | null }, [string, number, number]>(`SELECT id, title, label, body FROM tasks WHERE ${where}`)
    .all(...binds)
    .filter((t) => matchesSearch(find, t.id, ...(texts ? texts.get(t.id)! : [t.title, t.label, t.body])))
    .map((t) => t.id);
}

/**
 * `tasks.timeline`: the rows of one project that lived in the range, open ones first, then newest first; `state` narrows the rows,
 * `q` keeps what matches a search, `cursor` is the `next` of the previous page. Without a cursor the page holds every open row,
 * up to TIMELINE_OPEN_MAX.
 */
export function timelinePage(
  db: Database, chatOf: ChatOf, a: { project?: unknown; kind?: unknown; from?: unknown; to?: unknown; cursor?: unknown; state?: unknown; q?: unknown }, now: number,
): TimelinePage {
  const { project } = a;
  if (a.q !== undefined && typeof a.q !== "string") throw new CliError("q must be a string");
  const find = searchWords(a.q);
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
  const where = `project ${IN_LIST} AND ${ROWS[kind]} AND ${lived("?", "?")}`;
  const counts = db.query<TimelinePage["counts"], [string, number, number]>(
    `SELECT COUNT(*) FILTER (WHERE ${PICKED.open}) AS open, COUNT(*) FILTER (WHERE ${PICKED.done}) AS done,
       COUNT(*) FILTER (WHERE ${PICKED.cancelled}) AS cancelled FROM tasks WHERE ${where}`,
  ).get(projects, to, from)!;
  const holdsOpen = !cursor && (!state || state === "open");
  const limit = holdsOpen ? Math.max(TIMELINE_PAGE, Math.min(counts.open, TIMELINE_OPEN_MAX)) : TIMELINE_PAGE;
  const narrowed = `${where}${state ? ` AND ${PICKED[state]}` : ""}`;
  const matches = find.length ? matching(db, kind, narrowed, [projects, to, from], find) : null;
  const found = db.query<StoredRow, (string | number)[]>(
    `SELECT ${TASK_FIELDS}, (${OWNER_REQUEST}) AS owner, (${CLOSED}) AS closed FROM tasks
      WHERE ${narrowed}${matches ? ` AND id ${IN_LIST}` : ""}
        AND ((${CLOSED}) > ? OR ((${CLOSED}) = ? AND id < ?))
      ORDER BY closed, id DESC LIMIT ?`,
  ).all(projects, to, from, ...(matches ? [JSON.stringify(matches)] : []), after, after, afterId, limit + 1);
  const page = found.slice(0, limit);
  const last = page.at(-1);
  return {
    place,
    rows: rowsOf(db, chatOf, now, page, projects),
    next: found.length > limit && last ? `${last.closed}:${last.id}` : null,
    counts,
    knownFrom: db.query<{ at: number | null }, [string]>(TIMELINE_SQL.knownFrom).get(projects)!.at,
    ...(matches ? { matched: matches.length } : {}),
  };
}

/**
 * `tasks.timeline.projects`: what each visible project was asked and finished in the range and still has open of what existed in it;
 * the latest active first. A project whose timeline has a row in the range is listed even with all three at 0.
 */
export function timelineProjects(
  db: Database, a: { kind?: unknown; from?: unknown; to?: unknown }, hidden: readonly string[],
): { projects: TimelineProject[] } {
  const { kind, from, to } = rangeOf(a);
  const scopes = projectScopes(db, { all: true }, hidden);
  const keys = JSON.stringify(scopes.flatMap((s) => s.keys));
  const counts = db.query<{ project: string; asked: number; finished: number; open: number; held: number; active: number | null }, [string, string, number, number]>(
    `WITH first AS (${FIRST_MESSAGES} GROUP BY task_id),
     rows AS (
       SELECT t.project, COALESCE(first.at, t.created_at) AS asked, t.status, t.closedAt, t.open, t.existed, t.held
       FROM (SELECT id, project, status, created_at, ${CLOSED_AT} AS closedAt, NOT ${CLOSED} AS open, created_at < ?4 AS existed,
         ${lived("?4", "?3")} AS held FROM tasks WHERE project ${IN_LIST.replace("?", "?2")} AND ${ROWS[kind]}) t LEFT JOIN first ON first.id = t.id
     ),
     inside AS (
       SELECT project, open AND existed AS open, held, CASE WHEN asked >= ?3 AND asked < ?4 THEN asked END AS asked,
         CASE WHEN NOT open AND closedAt >= ?3 AND closedAt < ?4 THEN closedAt END AS closed, status
       FROM rows
     )
     SELECT project, COUNT(asked) AS asked, COUNT(closed) FILTER (WHERE status = 'done') AS finished, SUM(open) AS open, SUM(held) AS held,
       MAX(MAX(COALESCE(asked, 0), COALESCE(closed, 0))) AS active
     FROM inside GROUP BY project`,
  ).all(keys, keys, from, to);
  const byKey = new Map(counts.map((c) => [c.project, c]));
  const projects = scopes.map(({ keys: own, place }) => {
    const sum = { place, asked: 0, finished: 0, open: 0, held: 0, active: 0 };
    for (const c of own.flatMap((k) => byKey.get(k) ?? [])) {
      sum.asked += c.asked;
      sum.finished += c.finished;
      sum.open += c.open;
      sum.held += c.held;
      sum.active = Math.max(sum.active, c.active ?? 0);
    }
    return sum;
  }).filter((p) => p.asked || p.held)
    .sort((x, y) => y.active - x.active || x.place.name.localeCompare(y.place.name));
  return { projects: projects.map(({ active: _, held: __, ...p }) => p) };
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
