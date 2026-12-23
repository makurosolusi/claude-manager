import type { Database, SQLQueryBindings } from "bun:sqlite";
import type { OwnerQuestion, QuestionSource } from "../needs/needs.types.ts";
import { OPEN_STATUSES } from "./tasks.types.ts";

// Reads and writes of `owner_questions` (tasks.db). Every change of state is a compare-and-set, so a question is answered once.

const COLS = `id, manager_id AS managerId, project, task_id AS taskId, text, recommend, options, source, asked_at AS askedAt, passed, state,
  answer, by, closed_at AS closedAt, why, delivery_uuid AS deliveryUuid, delivered_at AS deliveredAt`;
type Row = Omit<OwnerQuestion, "options" | "delivered"> & { options: string };
const rowOf = (r: Row): OwnerQuestion => ({ ...r, options: JSON.parse(r.options), delivered: r.deliveredAt !== null });
const all = (db: Database, rest: string, ...binds: SQLQueryBindings[]): OwnerQuestion[] =>
  db.query<Row, SQLQueryBindings[]>(`SELECT ${COLS} FROM owner_questions ${rest}`).all(...binds).map(rowOf);
/** Runs an UPDATE and returns the rows it changed. */
const change = (db: Database, set: string, ...binds: SQLQueryBindings[]): OwnerQuestion[] =>
  db.query<Row, SQLQueryBindings[]>(`UPDATE owner_questions SET ${set} RETURNING ${COLS}`).all(...binds).map(rowOf);

export type NewQuestion = Pick<OwnerQuestion, "managerId" | "project" | "taskId" | "text" | "recommend" | "options" | "askedAt"> & { source: QuestionSource };

export const addQuestion = (db: Database, q: NewQuestion): OwnerQuestion =>
  rowOf(db.query<Row, SQLQueryBindings[]>(`INSERT INTO owner_questions (manager_id, project, task_id, text, recommend, options, source, asked_at) VALUES (?,?,?,?,?,?,?,?) RETURNING ${COLS}`)
    .get(q.managerId, q.project, q.taskId, q.text, q.recommend, JSON.stringify(q.options), q.source, q.askedAt)!);

export const getQuestion = (db: Database, id: number): OwnerQuestion | null => all(db, "WHERE id = ?", id)[0] ?? null;

/** The open questions of a chat, oldest first. */
export const openQuestions = (db: Database, managerId: string): OwnerQuestion[] => all(db, "WHERE state = 'open' AND manager_id = ? ORDER BY asked_at, id", managerId);

/** Questions of a chat answered or closed at or after `since`. */
export const closedSince = (db: Database, managerId: string, since: number): OwnerQuestion[] => all(db, "WHERE state <> 'open' AND manager_id = ? AND closed_at >= ?", managerId, since);

/** Stores his answer if the question is still open; null = somebody was first. `delivered`: the manager got his message `uuid` already. */
export const answerQuestion = (db: Database, id: number, answer: string, by: string, now: number, uuid: string | null = null): OwnerQuestion | null =>
  change(db, "state = 'answered', answer = ?, by = ?, closed_at = ?, delivery_uuid = ?, delivered_at = ? WHERE id = ? AND state = 'open'", answer, by, now, uuid, uuid ? now : null, id)[0] ?? null;

/** Opens an answered question again; null once its answer is on the way to the manager. */
export const reopenQuestion = (db: Database, id: number): OwnerQuestion | null =>
  change(db, "state = 'open', answer = NULL, by = NULL, closed_at = NULL WHERE id = ? AND state = 'answered' AND delivery_uuid IS NULL", id)[0] ?? null;

/** Closes an open question without an answer of his. */
export const closeQuestion = (db: Database, id: number, by: string, why: string, now: number): OwnerQuestion | null =>
  change(db, "state = 'closed', by = ?, why = ?, closed_at = ? WHERE id = ? AND state = 'open'", by, why, now, id)[0] ?? null;

/** He wrote in the chat without answering. */
export const passQuestions = (db: Database, managerId: string): void => void db.run("UPDATE owner_questions SET passed = passed + 1 WHERE state = 'open' AND manager_id = ?", [managerId]);

/** Open questions whose task is done or cancelled, or whose chat is not in `chats`. */
export function orphanQuestions(db: Database, chats: ReadonlySet<string>): { q: OwnerQuestion; why: "task" | "chat" }[] {
  const over = new Set(db.query<{ id: number }, string[]>(`SELECT q.id FROM owner_questions q JOIN tasks t ON t.id = q.task_id WHERE q.state = 'open' AND t.status NOT IN (${OPEN_STATUSES.map(() => "?").join(",")})`).all(...OPEN_STATUSES).map((r) => r.id));
  return all(db, "WHERE state = 'open'").filter((q) => !chats.has(q.managerId) || over.has(q.id)).map((q) => ({ q, why: chats.has(q.managerId) ? "task" : "chat" }));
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
