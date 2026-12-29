import type { Database, SQLQueryBindings } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { addHistory } from "../tasks/tasks.store.ts";
import { taskRef } from "../tasks/tasks.types.ts";
import { factsOf, rootOf, rowsOf } from "./rethink.facts.ts";
import { template } from "./rethink.note.ts";
import { FAILED_WAYS_MAX } from "./rethink.spent.ts";
import type { Estimates, Note, NoteView, RethinkView, Source, WayState } from "./rethink.types.ts";

// Notes, skips and trials of a request (tables: addRethinkTables in tasks.db.ts). Every step of any task of the request leads to
// the request itself, and every change is a line in its history.

const SENTENCE_MIN = 10;
const SENTENCE_MAX = 500;

/** The request a task belongs to. */
function requestId(db: Database, taskId: number): number {
  const root = rootOf(db, taskId);
  if (!root) throw new CliError(`${taskRef(taskId)} not found`, 1, "not_found");
  return root.id;
}

/** One sentence of the manager: flattened and masked. */
function sentence(raw: string, flag: string): string {
  const s = redactSecrets(raw).replace(/\s+/g, " ").trim();
  if (s.length < SENTENCE_MIN || s.length > SENTENCE_MAX) throw new CliError(`${flag} needs one sentence of ${SENTENCE_MIN} to ${SENTENCE_MAX} characters`);
  return s;
}

/** The history line, and the request's `updatedAt`: an open window reads it again only when that moves. */
function logged(db: Database, id: number, line: string, why: string | null, by: string, now: number): void {
  addHistory(db, id, { kind: "field", field: "rethink", new: line, why }, by, now);
  db.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [now, id]);
}

interface NoteRow { id: number; at: number; rootCause: string; sources: string; way: number; worksWhen: string; stopWhen: string; unchecked: number }
interface WayRow { n: number; name: string; chance: number; cost: string; proof: string; unusual: number; state: WayState; learned: string | null }

function sourcesOf(json: string): Source[] {
  try {
    const sources: unknown = JSON.parse(json);
    return Array.isArray(sources) ? (sources as Source[]) : [];
  } catch {
    return []; // a damaged row still shows its note
  }
}

function noteView(db: Database, r: NoteRow): NoteView {
  const ways = rowsOf<WayRow>(db, "SELECT n, name, chance, cost, proof, unusual, state, learned FROM rethink_ways WHERE note_id = ? ORDER BY n", r.id);
  return {
    id: r.id, at: r.at, rootCause: r.rootCause, sources: sourcesOf(r.sources),
    ways: ways.map(({ learned, unusual, ...w }) => ({ ...w, unusual: unusual === 1, ...(learned ? { learned } : {}) })),
    firstTrial: { way: r.way, worksWhen: r.worksWhen, stopWhen: r.stopWhen }, ...(r.unchecked ? { linksUnchecked: true as const } : {}),
  };
}

const notesOf = (db: Database, root: number, limit: number): NoteView[] => rowsOf<NoteRow>(db, `SELECT id, at, root_cause AS rootCause, sources, first_way AS way, works_when AS worksWhen,
    stop_when AS stopWhen, links_unchecked AS unchecked FROM rethink_notes WHERE task_id = ? AND kind = 'note' ORDER BY id DESC LIMIT ?`, root, limit).map((r) => noteView(db, r));

/** What the request's window shows, newest first; empty for an unknown task or an older database. */
export function viewOf(db: Database, taskId: number): RethinkView {
  const root = rootOf(db, taskId);
  if (!root) return { notes: [], skips: [] };
  return { notes: notesOf(db, root.id, -1), skips: rowsOf<{ at: number; why: string }>(db, "SELECT at, why FROM rethink_notes WHERE task_id = ? AND kind = 'skip' ORDER BY id DESC", root.id) };
}

/** The newest note of the request, whose ways are the ones to try. */
export function currentNote(db: Database, taskId: number): NoteView | null {
  const root = rootOf(db, taskId);
  return (root && notesOf(db, root.id, 1)[0]) ?? null;
}

/** Estimates against results, over every trial of every request that ended. */
export function recordOf(db: Database): Estimates {
  return rowsOf<Estimates>(db, "SELECT COUNT(*) AS n, COALESCE(SUM(state = 'worked'), 0) AS worked, COALESCE(AVG(chance), 0) AS said FROM rethink_ways WHERE state IN ('worked', 'failed')")[0] ?? { n: 0, worked: 0, said: 0 };
}

/** The note to fill in for a task's request. */
export function newNote(db: Database, taskId: number, now: number): string {
  const root = requestId(db, taskId);
  const failed = currentNote(db, root)?.ways.filter((w) => w.state === "failed").map((w) => w.name) ?? [];
  return template(taskRef(root), factsOf(db, root, now), recordOf(db), failed);
}

function insert(db: Database, sql: string, ...binds: SQLQueryBindings[]): number {
  return Number(db.run(sql, binds).lastInsertRowid);
}

/** Saves a checked note (checkNote) and puts its first way on trial. A way of an older note that was still on trial is set aside. */
export function saveNote(db: Database, taskId: number, note: Note, by: string, now: number, linksUnchecked = false): NoteView {
  return db.transaction(() => {
    const root = requestId(db, taskId);
    db.run("UPDATE rethink_ways SET state = 'open' WHERE state = 'trying' AND note_id IN (SELECT id FROM rethink_notes WHERE task_id = ?)", [root]);
    const id = insert(db, `INSERT INTO rethink_notes (task_id, at, by, kind, why, root_cause, sources, first_way, works_when, stop_when, links_unchecked)
      VALUES (?, ?, ?, 'note', ?, ?, ?, ?, ?, ?, ?)`, root, now, by, note.why, note.rootCause, JSON.stringify(note.sources), note.firstTrial.way, note.firstTrial.worksWhen, note.firstTrial.stopWhen, linksUnchecked ? 1 : 0);
    for (const w of note.ways) {
      const first = w.n === note.firstTrial.way;
      insert(db, "INSERT INTO rethink_ways (note_id, n, name, chance, cost, proof, unusual, state, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, w.n, w.name, w.chance, w.cost, w.proof, w.unusual ? 1 : 0, first ? "trying" : "open", first ? now : null);
    }
    logged(db, root, `thought again; trying way ${note.firstTrial.way}: ${note.ways.find((w) => w.n === note.firstTrial.way)?.name}`, note.rootCause.slice(0, SENTENCE_MAX), by, now);
    return currentNote(db, root)!;
  })();
}

/** Whether a skip would be taken: none since the last note. */
export const canSkip = (db: Database, root: number): boolean =>
  rowsOf<{ kind: string }>(db, "SELECT kind FROM rethink_notes WHERE task_id = ? ORDER BY id DESC LIMIT 1", root)[0]?.kind !== "skip";

/** "This is not a loop." Once until the next note, so it cannot take the note's place for good. */
export function skipNote(db: Database, taskId: number, why: string, by: string, now: number): void {
  const text = sentence(why, "--why");
  db.transaction(() => {
    const root = requestId(db, taskId);
    if (!canSkip(db, root)) throw new CliError(`${taskRef(root)} was skipped already since its last note; write one: claude-manager rethink new --task ${taskRef(root)}`, 1, "conflict");
    insert(db, "INSERT INTO rethink_notes (task_id, at, by, kind, why) VALUES (?, ?, ?, 'skip', ?)", root, now, by, text);
    logged(db, root, "not a loop", text, by, now);
  })();
}

/** The newest note and one of its ways, for a change of that way. */
function wayOf(db: Database, taskId: number, n: number) {
  const root = requestId(db, taskId);
  const note = currentNote(db, root);
  if (!note) throw new CliError(`${taskRef(root)} has no note yet: claude-manager rethink new --task ${taskRef(root)}`, 1, "not_found");
  const way = note.ways.find((w) => w.n === n);
  if (!way) throw new CliError(`the note of ${taskRef(root)} has no way ${n}; it has ${note.ways.map((w) => w.n).join(", ")}`, 1, "not_found");
  return { root, note, way };
}

/** Puts another way of the newest note on trial after one failed. */
export function tryWay(db: Database, taskId: number, n: number, by: string, now: number): NoteView {
  return db.transaction(() => {
    const { root, note, way } = wayOf(db, taskId, n);
    const again = `a new note is needed: claude-manager rethink new --task ${taskRef(root)}`;
    if (note.ways.filter((w) => w.state === "failed").length >= FAILED_WAYS_MAX) throw new CliError(`two ways failed, so ${again}`, 1, "conflict");
    if (!note.ways.some((w) => w.state === "open" || w.state === "trying")) throw new CliError(`no way is left, so ${again}`, 1, "conflict");
    const running = note.ways.find((w) => w.state === "trying");
    if (running) throw new CliError(`way ${running.n} is on trial; say first how it went: claude-manager rethink result --task ${taskRef(root)} --way ${running.n} --outcome worked|failed --learned "…"`, 1, "conflict");
    if (way.state !== "open") throw new CliError(`way ${n} was tried already and ${way.state}`, 1, "conflict");
    db.run("UPDATE rethink_ways SET state = 'trying', started_at = ? WHERE note_id = ? AND n = ?", [now, note.id, n]);
    logged(db, root, `trying way ${n}: ${way.name}`, null, by, now);
    return currentNote(db, root)!;
  })();
}

/** How the way on trial went, and what it taught. */
export function endTrial(db: Database, taskId: number, n: number, outcome: "worked" | "failed", learned: string, by: string, now: number): NoteView {
  const text = sentence(learned, "--learned");
  return db.transaction(() => {
    const { root, note, way } = wayOf(db, taskId, n);
    if (way.state !== "trying") throw new CliError(`way ${n} is not on trial (${way.state})`, 1, "conflict");
    db.run("UPDATE rethink_ways SET state = ?, learned = ?, ended_at = ? WHERE note_id = ? AND n = ?", [outcome, text, now, note.id, n]);
    logged(db, root, `way ${n} ${outcome}: ${way.name}`, text, by, now);
    return currentNote(db, root)!;
  })();
}
