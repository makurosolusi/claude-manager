import type { Database } from "bun:sqlite";
import { DRIVE_MAX_NO_PROGRESS, OWNER_ASSIGNEE } from "../host/drive.rules.ts";
import { heldSql } from "./tasks.held.ts";
import { byWork, sizeOf, spansOf, workedMs, type Ranked, type Size } from "./tasks.size.ts";
import { OPEN_STATUSES, isMaterial, isOwnRequest, type Task, type TaskPriority, type TaskStatus } from "./tasks.types.ts";

// Whose turn every open task is (docs/plans/nothing-forgotten-t2061.md, rule R1). The one answer for every reader.

export type Turn = "working" | "manager" | "owner" | "until" | "undecided" | "material";
export type HangKind = "request" | "step" | "task" | "document" | "note";
export interface HangRow {
  id: number;
  title: string;
  kind: HangKind;
  status: TaskStatus;
  priority: TaskPriority;
  managerId: string | null;
  parentId: number | null;
  turn: Turn;
  why: string;
  /** Place `pos` of `of` in its list (see `placed`); both 0 for material. */
  pos: number;
  of: number;
  /** With turn `until`: when it comes back (epoch milliseconds). */
  until?: number;
  /** How big its request is (tasks.size.ts), or it is itself when it belongs to none. */
  size: Size;
  /** Minutes that request was planned at; null when nobody said. */
  planned: number | null;
  /** Whole minutes helpers worked on that request and its steps, a running one until now. */
  worked: number;
  updatedAt: number;
}
export interface HangCounts { open: number; working: number; manager: number; owner: number; until: number; undecided: number; material: number }
export interface Hanging { rows: HangRow[]; counts: HangCounts }

/** Longest part of a blocked reason that `why` quotes. */
const REASON_MAX = 80;
const MIN_MS = 60_000;

const OPEN_IN = OPEN_STATUSES.map((s) => `'${s}'`).join(",");

interface Row {
  id: number; title: string; status: TaskStatus; priority: TaskPriority; managerId: string | null; parentId: number | null;
  project: string; source: Task["source"]; taskKind: Task["kind"]; assignee: string | null; reason: string | null; createdAt: number; updatedAt: number;
  /** The top of its parent chain with what a step takes from it; itself for a row above all. */
  top: number; topPriority: TaskPriority; planned: number | null; topCreatedAt: number;
}
interface RunSpan { top: number; startedAt: number; endedAt: number | null; resumedAt: number | null; firstEnd: number | null }
type Verdict = Pick<HangRow, "turn" | "why" | "until">;

const kindOf = (r: Row): HangKind => {
  if (r.taskKind === "research" || r.taskKind === "plan") return "document";
  if (r.source === "brain") return "note";
  if (isOwnRequest({ source: r.source, parentId: r.parentId, kind: r.taskKind })) return "request";
  return r.parentId === null ? "task" : "step";
};
const materialRow = (r: Row) => isMaterial({ kind: r.taskKind, source: r.source });

/** `2027-01-05`, in local time like the dates the owner reads. */
const dateOf = (at: number) => new Date(at).toLocaleDateString("sv-SE");

function managerWhy(r: Row): string {
  if (r.status === "review") return "in review, not closed";
  if (r.status === "in_progress") return "in progress, nobody works on it";
  if (r.status !== "blocked") return "not started";
  if (!r.reason) return "blocked";
  return `blocked: ${r.reason.length > REASON_MAX ? `${r.reason.slice(0, REASON_MAX)}…` : r.reason}`;
}

/** Task id to its oldest open question; empty in a database from before questions. */
function questionsOn(db: Database): Map<number, number> {
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'owner_questions'").get()) return new Map();
  return new Map(db.query<{ task: number; id: number }, []>(
    "SELECT task_id AS task, MIN(id) AS id FROM owner_questions WHERE state = 'open' AND task_id IS NOT NULL GROUP BY task_id").all().map((q) => [q.task, q.id]));
}

/** Manager to the time of Drive's last wake, for the ones where Drive stopped; empty in a database from before that column. */
function stoppedSince(db: Database): Map<string, number> {
  if (!db.query("SELECT 1 FROM pragma_table_info('drive_state') WHERE name = 'woke_at'").get()) return new Map();
  return new Map(db.query<{ id: string; at: number }, [number]>("SELECT manager_id AS id, woke_at AS at FROM drive_state WHERE no_progress >= ?")
    .all(DRIVE_MAX_NO_PROGRESS).map((s) => [s.id, s.at]));
}

/** Each task with the top of its parent chain. */
const TOPS = "WITH RECURSIVE tops(id, top) AS (SELECT id, id FROM tasks WHERE parent_id IS NULL UNION ALL SELECT c.id, tops.top FROM tasks c JOIN tops ON c.parent_id = tops.id)";

/** Every run of a whole family, closed steps too; without the first end of a resumed run in a database from before that column. */
function runSpans(db: Database): RunSpan[] {
  const firstEnd = db.query("SELECT 1 FROM pragma_table_info('task_runs') WHERE name = 'ends'").get() ? "CASE WHEN json_valid(r.ends) THEN json_extract(r.ends, '$[0]') END" : "NULL";
  return db.query<RunSpan, []>(`${TOPS} SELECT tops.top, r.started_at AS startedAt, r.ended_at AS endedAt, r.resumed_at AS resumedAt, ${firstEnd} AS firstEnd
    FROM task_runs r JOIN tops ON tops.id = r.task_id WHERE tops.top IN (SELECT o.top FROM tops o JOIN tasks t ON t.id = o.id WHERE t.status IN (${OPEN_IN}))`).all();
}

/** Every open row with its turn, in the order of the work. A fixed number of queries, whatever the number of rows. */
function judged(db: Database, now: number): { row: Row; hang: HangRow }[] {
  const { rows, spans, running, holds, questions, stopped } = db.transaction(() => ({
    rows: db.query<Row, []>(`${TOPS} SELECT t.id, t.title, t.status, t.priority, t.manager_id AS managerId, t.parent_id AS parentId, t.project, t.source, t.kind AS taskKind,
      t.assignee_name AS assignee, t.why AS reason, t.created_at AS createdAt, t.updated_at AS updatedAt,
      top.id AS top, top.priority AS topPriority, top.est_min AS planned, top.created_at AS topCreatedAt
      FROM tasks t LEFT JOIN tops ON tops.id = t.id JOIN tasks top ON top.id = COALESCE(tops.top, t.id) WHERE t.status IN (${OPEN_IN})`).all(),
    spans: runSpans(db),
    // A run counts for its own row and for every row above it, whatever the status of the step.
    running: new Set(db.query<{ id: number }, []>(
      "WITH RECURSIVE up(id) AS (SELECT task_id FROM task_runs WHERE ended_at IS NULL UNION SELECT t.parent_id FROM tasks t JOIN up ON t.id = up.id WHERE t.parent_id IS NOT NULL) SELECT id FROM up").all().map((r) => r.id)),
    holds: new Map(db.query<{ id: number; until: number | null }, []>(
      `SELECT h.task_id AS id, h.until FROM task_holds h JOIN tasks t ON t.id = h.task_id WHERE ${heldSql("t")}`).all().map((h) => [h.id, h.until])),
    questions: questionsOn(db),
    stopped: stoppedSince(db),
  }))();

  const families = Map.groupBy(spans, (s) => s.top);
  const workedOf = new Map<number, number>();
  const sizing = (r: Row): Pick<HangRow, "size" | "planned" | "worked"> => {
    let worked = workedOf.get(r.top);
    if (worked === undefined) {
      worked = Math.floor(workedMs((families.get(r.top) ?? []).flatMap((s) => spansOf(s, now)), r.topCreatedAt) / MIN_MS);
      workedOf.set(r.top, worked);
    }
    return { size: sizeOf(r.planned, worked), planned: r.planned, worked };
  };

  const byId = new Map(rows.map((r) => [r.id, r]));
  const steps = new Map<number, Row[]>();
  for (const r of rows) {
    if (r.parentId === null || materialRow(r)) continue;
    const list = steps.get(r.parentId);
    if (list) list.push(r);
    else steps.set(r.parentId, [r]);
  }

  const turnOf = (r: Row): Verdict => {
    const kind = kindOf(r);
    if (running.has(r.id)) return { turn: "working", why: "a helper is working" };
    if (materialRow(r)) return { turn: "material", why: "" };
    const until = holds.get(r.id);
    if (typeof until === "number") return { turn: "until", why: `put off until ${dateOf(until)}`, until };
    const question = questions.get(r.id) ?? (r.parentId === null ? undefined : questions.get(r.parentId));
    if (question !== undefined) return { turn: "owner", why: `question Q-${question} waits for the owner` };
    const below = kind === "request" ? steps.get(r.id) : undefined;
    if (r.assignee === OWNER_ASSIGNEE || below?.every((s) => s.assignee === OWNER_ASSIGNEE)) return { turn: "owner", why: "waits on the owner" };
    if (until === null) return { turn: "undecided", why: "kept without a date" };
    const parent = r.parentId !== null && holds.has(r.parentId) ? byId.get(r.parentId) : undefined;
    if (parent) return turnOf(parent);
    if (r.status === "backlog" && kind !== "request") return { turn: "undecided", why: "not decided yet" };
    const wokeAt = r.managerId === null ? undefined : stopped.get(r.managerId);
    const standing = wokeAt !== undefined && r.updatedAt <= wokeAt ? `, standing still since ${dateOf(r.updatedAt)}` : "";
    return { turn: "manager", why: `${managerWhy(r)}${standing}` };
  };

  const ranked = ({ row, hang }: { row: Row; hang: HangRow }): Ranked => ({
    id: row.id, material: hang.turn === "material", urgent: row.topPriority === 0, size: hang.size, going: row.status === "in_progress", priority: row.priority, at: row.createdAt,
  });
  return rows.map((row) => ({
    row,
    hang: {
      id: row.id, title: row.title, kind: kindOf(row), status: row.status, priority: row.priority, managerId: row.managerId,
      parentId: row.parentId, ...turnOf(row), pos: 0, of: 0, ...sizing(row), updatedAt: row.updatedAt,
    },
  })).sort((a, b) => byWork(ranked(a), ranked(b)));
}

/** Copies of `rows`, in their order, numbered 1 to n over the rows that are not material. */
export function placed(rows: readonly HangRow[]): HangRow[] {
  const of = rows.filter((r) => r.turn !== "material").length;
  let pos = 0;
  return rows.map((r) => (r.turn === "material" ? { ...r, pos: 0, of: 0 } : { ...r, pos: ++pos, of }));
}

export function countsOf(rows: readonly HangRow[]): HangCounts {
  const counts: HangCounts = { open: 0, working: 0, manager: 0, owner: 0, until: 0, undecided: 0, material: 0 };
  for (const r of rows) {
    counts[r.turn]++;
    if (r.turn !== "material") counts.open++;
  }
  return counts;
}

const listOf = (rows: HangRow[]): Hanging => ({ rows: placed(rows), counts: countsOf(rows) });

/** The open rows of a project (its key as the board has it, see `canonKey`) and/or a manager. `now` is the reader's clock; a hold ends when tasks.decide returns it. */
export function hangingOf(db: Database, a: { project?: string; managerId?: string; now: number }): Hanging {
  return listOf(judged(db, a.now)
    .filter(({ row }) => (a.project === undefined || row.project === a.project) && (a.managerId === undefined || row.managerId === a.managerId))
    .map((j) => j.hang));
}

/** Every open row once. */
export const allHanging = (db: Database, now: number): Hanging => hangingOf(db, { now });
