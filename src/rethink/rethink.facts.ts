import type { Database, SQLQueryBindings } from "bun:sqlite";
import { withoutMarks } from "../attachments/picture.marks.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { stripPointing } from "../tasks/pointing.line.ts";
import { stripReply } from "../tasks/reply.line.ts";
import { readTrack } from "../verify/verify.track.ts";
import type { TrackLine } from "../verify/verify.types.ts";
import { goalOf, STUCK_WINDOW_MS, stuckOn } from "./rethink.rule.ts";
import type { Facts, Round, Words } from "./rethink.types.ts";

// Reads what the rule looks at from tasks.db and the track record. A database of an older version has no signal, it never throws.

/** Rounds of these roles are tries. */
const WORK_ROLES = "('coder','debugger')";
/** Track sources that say the work itself failed; an inaccurate claim in a report (`claims`, `check`) does not. */
const FAILED_BY = ["status", "review", "revert"];
/** A message the app wrote (a Drive reminder, a note of the command line) or an agent block, not his words. */
const NOT_HIS = /^\s*(?:<|\[claude-manager\])/;
/** What he said when he pressed the button and wrote nothing. */
const NOT_RIGHT = "Not right yet";
/** The words of a press and the same words as a message, this close together, are one. */
const SAME_PRESS_MS = 10 * 60_000;
const IN_WORKTREE = /^(.*?)\/\.claude\/worktrees\/[^/]+\//;

export const NO_FACTS: Facts = { request: null, words: [], rounds: [], openedAt: 0 };

/** The rows of a query; none when a table or column is not there yet. */
export function rowsOf<T>(db: Database, sql: string, ...binds: SQLQueryBindings[]): T[] {
  try {
    return db.query<T, SQLQueryBindings[]>(sql).all(...binds);
  } catch (err) {
    if (/no such (?:table|column)/.test((err as Error).message)) return [];
    throw new Error(`rethink: reading tasks.db: ${(err as Error).message}`, { cause: err });
  }
}

/** The top of a task's parent chain; null for an unknown task. */
export function rootOf(db: Database, id: number): { id: number; title: string; project: string } | null {
  return rowsOf<{ id: number; title: string; project: string }>(db, `WITH RECURSIVE up(id, n) AS (SELECT id, 0 FROM tasks WHERE id = ?
      UNION SELECT t.parent_id, n + 1 FROM tasks t JOIN up ON t.id = up.id WHERE t.parent_id IS NOT NULL AND n < 50)
    SELECT t.id, t.title, t.project FROM up JOIN tasks t ON t.id = up.id ORDER BY n DESC LIMIT 1`, id)[0] ?? null;
}

const TREE = "WITH RECURSIVE tree(id) AS (SELECT ?1 UNION SELECT t.id FROM tasks t JOIN tree ON t.parent_id = tree.id)";

/** Whether a coder or debugger round on the request of `taskId` had ended before `before`. */
export function workedOn(db: Database, taskId: number, before: number): boolean {
  const root = rootOf(db, taskId);
  if (!root) return false;
  const any = (ended: string) => rowsOf(db, `${TREE} SELECT 1 FROM task_runs WHERE task_id IN (SELECT id FROM tree) AND role IN ${WORK_ROLES} AND ${ended} LIMIT 1`, root.id, before).length > 0;
  // The second finds the earlier ends of a resumed run; nothing in a database of an older version.
  return any("ended_at < ?2") || any("EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(ends) THEN ends ELSE '[]' END) WHERE value < ?2)");
}

interface WordRow { uuid: string; text: string; at: number; stillWrong?: number | null }

/** The inbox rows of a request; without `still_wrong` in a database of an older version. */
function inboxOn(db: Database, root: number): WordRow[] {
  const select = (more: string) => rowsOf<WordRow>(db, `${TREE} SELECT msg_uuid AS uuid, text, at${more} FROM task_inbox WHERE task_id IN (SELECT id FROM tree) ORDER BY at, id`, root);
  const rows = select(", still_wrong AS stillWrong");
  return rows.length ? rows : select("");
}

/** His own words, a reply's quote, pointing line and picture marks taken out; an answer to a question of ours is left out. */
function wordsOn(db: Database, root: number): Words[] {
  const answers = new Set(rowsOf<{ uuid: string }>(db, "SELECT delivery_uuid AS uuid FROM owner_questions WHERE delivery_uuid IS NOT NULL").map((r) => r.uuid));
  return inboxOn(db, root)
    .filter((r) => !answers.has(r.uuid) && !NOT_HIS.test(r.text))
    .map((r) => ({ at: r.at, text: redactSecrets(withoutMarks(stripPointing(stripReply(r.text))).trim()), ...(typeof r.stillWrong === "number" ? { stillWrong: r.stillWrong === 1 } : {}) }))
    .filter((w) => w.text !== "");
}

/** Each time he pressed "Not right yet", with his words; one he took back, or a manager's own reopening, is none. */
function pressesOn(db: Database, root: number): Words[] {
  // `+kind` keeps SQLite on the index by task; the one by kind reads every change of every task.
  const rows = rowsOf<{ taskId: number; act: string; why: string | null; by: string; at: number }>(db, `${TREE} SELECT task_id AS taskId, new AS act, why, by, at FROM task_history
    WHERE task_id IN (SELECT id FROM tree) AND +kind = 'field' AND field = 'decision' ORDER BY id`, root);
  return rows.filter((r, i) => r.act === "reopen" && /^(?:owner|telegram):/.test(r.by) && rows.slice(i + 1).find((x) => x.taskId === r.taskId)?.act !== "undo")
    .map((r) => ({ at: r.at, text: redactSecrets(r.why ?? "").trim() || NOT_RIGHT, pressed: true as const }));
}

/** What he wrote and what he pressed, oldest first. The words of a press that were also sent as a message count once. */
function saidOn(db: Database, root: number): Words[] {
  const presses = pressesOn(db, root);
  const typed = wordsOn(db, root).filter((w) => !presses.some((p) => p.text === w.text && Math.abs(p.at - w.at) <= SAME_PRESS_MS));
  return [...typed, ...presses].sort((a, b) => a.at - b.at);
}

/** `evidence` of a run; broken JSON says nothing. */
function evidenceOf(json: string | null): { files: string[]; status: unknown } {
  try {
    const e = JSON.parse(json ?? "null") as { files?: unknown; status?: unknown } | null;
    return { files: Array.isArray(e?.files) ? e.files.filter((f): f is string => typeof f === "string") : [], status: e?.status };
  } catch {
    return { files: [], status: undefined };
  }
}

interface RunRow { taskId: number; inTree: number; title: string; role: string; model: string | null; rid: string | null; evidence: string | null; at: number; endedAt: number | null; ends?: string | null; outcome: string | null; cwd: string }

/** The file as the project knows it: out of a worktree, and relative to the project. */
function plainPaths(cwd: string, files: readonly string[]): string[] {
  const root = `${cwd}/`.replace(IN_WORKTREE, "$1/").toLowerCase(); // a project may be typed in another case
  return [...new Set(files)].map((file) => {
    const f = file.includes("/.claude/worktrees/") ? file.replace(IN_WORKTREE, "$1/") : file;
    return f.slice(0, root.length).toLowerCase() === root ? f.slice(root.length) : f;
  });
}

/** Every end of a run. A row without the list (or with broken JSON) has only its last one. */
function endsOf(r: RunRow): number[] {
  let list: unknown = null;
  try {
    list = JSON.parse(r.ends ?? "null");
  } catch {
    // Broken JSON reads like NULL.
  }
  const ends = Array.isArray(list) ? list.filter((e): e is number => typeof e === "number") : [];
  // An older binary writes `ended_at` without adding to the list.
  return r.endedAt === null || ends.includes(r.endedAt) ? ends : [...ends, r.endedAt];
}

function roundOf(r: RunRow, lines: readonly TrackLine[]): Round {
  const e = evidenceOf(r.evidence);
  const brief = lines.find((l) => l.brief)?.brief ?? "";
  // A round that was BLOCKED waited for something; it is not a try that failed. Resumed and ended DONE, its BLOCKED track line stays.
  const failing = lines.filter((l) => l.outcome === "wrong" && FAILED_BY.includes(l.source) && !(l.source === "status" && (e.status === "BLOCKED" || e.status === "DONE"))).map((l) => Date.parse(l.at)).filter(Number.isFinite);
  if (r.outcome === "failed" && e.status !== "BLOCKED" && r.endedAt !== null) failing.push(r.endedAt);
  return {
    taskId: r.taskId, onRequest: r.inTree === 1, role: r.role, model: r.model, goal: goalOf(brief) || r.title, brief,
    files: [...new Set(plainPaths(r.cwd, [...e.files, ...lines.flatMap((l) => l.files ?? [])]))],
    at: r.at, endedAt: r.endedAt, ends: endsOf(r), outcome: r.outcome, failedAt: failing.length ? Math.min(...failing) : null,
  };
}

function roundsOn(db: Database, root: { id: number; project: string }, at: number, track: readonly TrackLine[]): Round[] {
  const select = (more: string) => rowsOf<RunRow>(db, `${TREE} SELECT r.task_id AS taskId, r.task_id IN (SELECT id FROM tree) AS inTree, t.title, r.role, r.model, r.rid, r.evidence,
      r.started_at AS at, r.ended_at AS endedAt, r.outcome, t.cwd${more} FROM task_runs r JOIN tasks t ON t.id = r.task_id
    WHERE r.role IN ${WORK_ROLES} AND (r.task_id IN (SELECT id FROM tree) OR (t.project = ?2 AND r.ended_at > ?3)) ORDER BY r.started_at, r.run_key`, root.id, root.project, at - STUCK_WINDOW_MS);
  const withEnds = select(", r.ends");
  const rows = withEnds.length ? withEnds : select(""); // no `ends` in a database of an older version
  const wanted = new Set(rows.map((r) => r.rid));
  const byRid = Map.groupBy(track.filter((l) => wanted.has(l.rid)), (l) => l.rid);
  return rows.map((r) => roundOf(r, (r.rid && byRid.get(r.rid)) || []));
}

/** When the request was last thought about: a note, a skip, or a way put on trial. */
const openedAt = (db: Database, root: number): number =>
  Math.max(0, ...rowsOf<{ at: number | null }>(db, "SELECT MAX(at) AS at FROM rethink_notes WHERE task_id = ?", root).map((r) => r.at ?? 0),
    ...rowsOf<{ at: number | null }>(db, "SELECT MAX(w.started_at) AS at FROM rethink_ways w JOIN rethink_notes n ON n.id = w.note_id WHERE n.task_id = ?", root).map((r) => r.at ?? 0));

/** The request of `taskId` when his words hold its next coder at the time `at`; null otherwise. */
export function saidInCircles(db: Database, taskId: number, at: number, track: () => readonly TrackLine[] = readTrack): number | null {
  const facts = factsOf(db, taskId, at, track);
  const stuck = stuckOn(facts, { taskId, role: "coder", brief: "", at }, at);
  return stuck?.why.includes("owner") ? facts.request!.id : null;
}

/** What is known about the request of `taskId` at the time `at`. */
export function factsOf(db: Database, taskId: number, at: number, track: () => readonly TrackLine[] = readTrack): Facts {
  const root = rootOf(db, taskId);
  if (!root) return NO_FACTS;
  return { request: { id: root.id, title: redactSecrets(root.title) }, words: saidOn(db, root.id), rounds: roundsOn(db, root, at, track()), openedAt: openedAt(db, root.id) };
}
