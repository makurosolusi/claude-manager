import type { Database, SQLQueryBindings } from "bun:sqlite";
import type { OwnerQuestion, PickState, QuestionSource } from "../needs/needs.types.ts";
import { handToTeam, parkAgain } from "./tasks.parked.ts";
import { OPEN_STATUSES } from "./tasks.types.ts";

// Reads and writes of `owner_questions` (tasks.db). Every change of state is a compare-and-set, so a question is answered once.

const COLS = `id, manager_id AS managerId, project, task_id AS taskId, text, recommend, options, pictures, place, source, asked_at AS askedAt, passed, state,
  answer, by, closed_at AS closedAt, why, delivery_uuid AS deliveryUuid, delivered_at AS deliveredAt`;
type Row = Omit<OwnerQuestion, "options" | "pictures" | "delivered"> & { options: string; pictures: string | null };

/** Per database: where a broken row is reported, and the ids named already. */
const reports = new WeakMap<Database, { log: (line: string) => void; told: Set<number> }>();
export const reportBrokenRows = (db: Database, log: (line: string) => void): void => void reports.set(db, { log, told: new Set() });
function broken(db: Database, id: number, what: string): void {
  const r = reports.get(db);
  if (!r || r.told.has(id)) return;
  r.told.add(id);
  r.log(`questions: the stored Q-${id} is broken: ${what}`);
}

const STRINGS = ["managerId", "project", "text", "source", "state"] as const;
const NUMBERS = ["askedAt", "passed"] as const;
const orNull = (v: unknown, type: "string" | "number") => v === null || typeof v === type;
/** Every value has the type the code counts on (SQLite keeps any type in any column), and an answered row has its answer. */
const sound = (r: Row): boolean => STRINGS.every((k) => typeof r[k] === "string") && NUMBERS.every((k) => typeof r[k] === "number")
  && [r.recommend, r.place, r.answer, r.by, r.why, r.deliveryUuid].every((v) => orNull(v, "string")) && [r.taskId, r.closedAt, r.deliveredAt].every((v) => orNull(v, "number"))
  && (r.state !== "answered" || (r.answer !== null && r.closedAt !== null));

/** The options or pictures; none when they cannot be read, so the question can still be answered in his own words. */
function textsOf(db: Database, id: number, column: "options" | "pictures", stored: string | null): string[] {
  if (stored === null) return [];
  let v: unknown;
  try {
    v = JSON.parse(stored);
  } catch (err) {
    broken(db, id, `its ${column} are no JSON (${(err as Error).name}); read as none`);
    return [];
  }
  if (Array.isArray(v) && v.every((o) => typeof o === "string")) return v;
  broken(db, id, `its ${column} are no list of texts; read as none`);
  return [];
}

/** The rows as questions; one that cannot be read is left out and logged once, so it stops nothing else. */
const questionsOf = (db: Database, rows: Row[]): OwnerQuestion[] => rows.flatMap((r) => {
  if (sound(r)) return { ...r, options: textsOf(db, r.id, "options", r.options), pictures: textsOf(db, r.id, "pictures", r.pictures), delivered: r.deliveredAt !== null };
  broken(db, r.id, "a value has the wrong type; left out");
  return [];
});
const all = (db: Database, rest: string, ...binds: SQLQueryBindings[]): OwnerQuestion[] =>
  questionsOf(db, db.query<Row, SQLQueryBindings[]>(`SELECT ${COLS} FROM owner_questions ${rest}`).all(...binds));
/** Runs an UPDATE and returns the rows it changed. */
const change = (db: Database, set: string, ...binds: SQLQueryBindings[]): OwnerQuestion[] =>
  questionsOf(db, db.query<Row, SQLQueryBindings[]>(`UPDATE owner_questions SET ${set} RETURNING ${COLS}`).all(...binds));

export type NewQuestion = Pick<OwnerQuestion, "managerId" | "project" | "taskId" | "text" | "recommend" | "options" | "askedAt"> & { source: QuestionSource; pictures?: string[]; place?: string | null };

export const addQuestion = (db: Database, q: NewQuestion): OwnerQuestion =>
  questionsOf(db, db.query<Row, SQLQueryBindings[]>(`INSERT INTO owner_questions (manager_id, project, task_id, text, recommend, options, pictures, place, source, asked_at) VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING ${COLS}`)
    .all(q.managerId, q.project, q.taskId, q.text, q.recommend, JSON.stringify(q.options), q.pictures?.length ? JSON.stringify(q.pictures) : null, q.place ?? null, q.source, q.askedAt))[0]!;

export const getQuestion = (db: Database, id: number): OwnerQuestion | null => all(db, "WHERE id = ?", id)[0] ?? null;

/** The open questions of a chat, oldest first. */
export const openQuestions = (db: Database, managerId: string): OwnerQuestion[] => all(db, "WHERE state = 'open' AND manager_id = ? ORDER BY asked_at, id", managerId);

/** The open questions of every chat. */
export const everyOpenQuestion = (db: Database): OwnerQuestion[] => all(db, "WHERE state = 'open'");

/**
 * Whether something about these tasks still waits: an open question, or an answer given after `since` that its manager has not got.
 * A question filed without a task may be about any request of its chat (`chats`). Each half reads its own index, never the settled ones.
 */
export function waitsOnAnswer(db: Database, tasks: readonly number[], chats: readonly string[], since: number): boolean {
  const marks = (n: number) => Array(n).fill("?").join(",");
  const about = `(task_id IN (${marks(tasks.length)}) OR (task_id IS NULL AND manager_id IN (${marks(chats.length)})))`;
  return all(db, `WHERE state = 'open' AND ${about}`, ...tasks, ...chats).length > 0
    || all(db, `WHERE state = 'answered' AND delivered_at IS NULL AND closed_at > ? AND ${about}`, since, ...tasks, ...chats).length > 0;
}

/** Where the newest `max` choices with pictures stand, for their cards in the chat. */
export const newestPicks = (db: Database, max: number): PickState[] => all(db, "WHERE pictures IS NOT NULL ORDER BY id DESC LIMIT ?", max)
  .map((q) => ({ id: q.id, state: q.state, answer: q.answer, undoable: q.state === "answered" && q.deliveryUuid === null }));

/** Questions of a chat answered or closed at or after `since`. */
export const closedSince = (db: Database, managerId: string, since: number): OwnerQuestion[] => all(db, "WHERE state <> 'open' AND manager_id = ? AND closed_at >= ?", managerId, since);

/** Stores his answer if the question is still open; null = somebody was first. `delivered`: the manager got his message `uuid` already. */
export const answerQuestion = (db: Database, id: number, answer: string, by: string, now: number, uuid: string | null = null): OwnerQuestion | null => db.transaction(() => {
  const q = change(db, "state = 'answered', answer = ?, by = ?, closed_at = ?, delivery_uuid = ?, delivered_at = ? WHERE id = ? AND state = 'open'", answer, by, now, uuid, uuid ? now : null, id)[0] ?? null;
  // Its task waits on him no more, unless another question about it does.
  if (q?.taskId != null && !all(db, "WHERE state = 'open' AND task_id = ?", q.taskId).length) handToTeam(db, q.taskId, actOf(q.id), by, now);
  return q;
}).immediate();

const actOf = (id: number) => `Q-${id}`;
/** Opens the answered questions of `where` again, each with its task as it was before the answer. */
const reopen = (db: Database, where: string, now: number, ...binds: SQLQueryBindings[]): OwnerQuestion[] => db.transaction(() => {
  const was = all(db, `WHERE ${where}`, ...binds);
  const items = change(db, `state = 'open', answer = NULL, by = NULL, closed_at = NULL, delivery_uuid = NULL, delivered_at = NULL WHERE ${where}`, ...binds);
  for (const q of was) if (q.taskId !== null) parkAgain(db, q.taskId, actOf(q.id), q.by ?? "host", now);
  return items;
}).immediate();

/** Opens an answered question again; null once its answer is on the way to the manager. */
export const reopenQuestion = (db: Database, id: number, now: number): OwnerQuestion | null =>
  reopen(db, "id = ? AND state = 'answered' AND delivery_uuid IS NULL", now, id)[0] ?? null;

/** Opens again the questions his message `uuid` in chat `managerId` answered: he took it back before the manager read it. */
export const reopenAnsweredBy = (db: Database, managerId: string, uuid: string, now = Date.now()): OwnerQuestion[] =>
  reopen(db, "state = 'answered' AND delivery_uuid = ? AND manager_id = ?", now, uuid, managerId);

/** Closes an open question without an answer of his. */
export const closeQuestion = (db: Database, id: number, by: string, why: string, now: number): OwnerQuestion | null =>
  change(db, "state = 'closed', by = ?, why = ?, closed_at = ? WHERE id = ? AND state = 'open'", by, why, now, id)[0] ?? null;

/** He wrote in the chat without answering. */
export const passQuestions = (db: Database, managerId: string): void => void db.run("UPDATE owner_questions SET passed = passed + 1 WHERE state = 'open' AND manager_id = ?", [managerId]);

/** Open questions whose task is done or cancelled, or whose chat is not in `chats`. */
export function orphanQuestions(db: Database, chats: ReadonlySet<string>): { q: OwnerQuestion; why: "task" | "chat" }[] {
  const over = new Set(db.query<{ id: number }, string[]>(`SELECT q.id FROM owner_questions q JOIN tasks t ON t.id = q.task_id WHERE q.state = 'open' AND t.status NOT IN (${OPEN_STATUSES.map(() => "?").join(",")})`).all(...OPEN_STATUSES).map((r) => r.id));
  return everyOpenQuestion(db).filter((q) => !chats.has(q.managerId) || over.has(q.id)).map((q) => ({ q, why: chats.has(q.managerId) ? "task" : "chat" }));
}

/** Answers the manager has not got yet, oldest first. */
export const undelivered = (db: Database): OwnerQuestion[] => all(db, "WHERE state = 'answered' AND delivered_at IS NULL ORDER BY closed_at, id");

/** Puts `ids` into one delivery; from here on Undo is refused. */
export function claimDelivery(db: Database, ids: readonly number[], uuid: string): void {
  db.run(`UPDATE owner_questions SET delivery_uuid = ? WHERE state = 'answered' AND delivery_uuid IS NULL AND id IN (${ids.map(() => "?").join(",")})`, [uuid, ...ids]);
}
export const markDelivered = (db: Database, uuid: string, now: number): void => void db.run("UPDATE owner_questions SET delivered_at = ? WHERE delivery_uuid = ? AND delivered_at IS NULL", [now, uuid]);

/** True when his message `uuid` answered a question before. */
export const answeredBy = (db: Database, uuid: string): boolean => db.query("SELECT 1 FROM owner_questions WHERE delivery_uuid = ?").get(uuid) !== null;
