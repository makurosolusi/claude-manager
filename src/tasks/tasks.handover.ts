import type { Database, SQLQueryBindings } from "bun:sqlite";
import { hangingOf } from "./tasks.hanging.ts";
import { OPEN_STATUSES } from "./tasks.types.ts";

// A chat that goes on in a new one (host/chat.next.ts) takes its open work along: one write, so each request has one chat at any time.

/** What moves, read before it does, for the first turn of the new chat. */
export interface OpenWork { requests: { id: number; title: string }[]; tasks: { id: number; title: string }[]; questions: { id: number; text: string }[]; unfiled: number }

const OPEN = OPEN_STATUSES.map((s) => `'${s}'`).join(",");
const all = <T>(db: Database, sql: string, ...binds: SQLQueryBindings[]) => db.query<T, SQLQueryBindings[]>(sql).all(...binds);

export function openWorkOf(db: Database, managerId: string): OpenWork {
  const requests = all<OpenWork["requests"][number]>(db, `SELECT id, title FROM tasks WHERE manager_id = ? AND kind = 'request' AND status IN (${OPEN}) ORDER BY id`, managerId);
  const asked = new Set(requests.map((r) => r.id));
  return {
    requests,
    tasks: hangingOf(db, { managerId, now: Date.now() }).rows.filter((r) => r.turn !== "material" && !asked.has(r.id)).map(({ id, title }) => ({ id, title })),
    questions: all(db, "SELECT id, text FROM owner_questions WHERE manager_id = ? AND state = 'open' ORDER BY id", managerId),
    unfiled: all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM task_inbox WHERE manager_id = ? AND state = 'open'", managerId)[0]!.n,
  };
}

/** An answer of his is on its way to this chat: moving it now could bring it twice, or never. */
export const answerUnderway = (db: Database, managerId: string): boolean =>
  all(db, "SELECT 1 FROM owner_questions WHERE manager_id = ? AND state = 'answered' AND delivered_at IS NULL LIMIT 1", managerId).length > 0;

/** An answer of his is being sent to this chat right now: it can't be called back. */
export const answerSending = (db: Database, managerId: string): boolean =>
  all(db, "SELECT 1 FROM owner_questions WHERE manager_id = ? AND state = 'answered' AND delivered_at IS NULL AND delivery_uuid IS NOT NULL LIMIT 1", managerId).length > 0;

/** Per table, the rows that go along with a chat's work: the open tasks, the questions that are open or whose answer was not delivered yet, and the messages not filed yet. */
export const MOVES_ALONG = {
  tasks: `status IN (${OPEN})`,
  owner_questions: "(state = 'open' OR (state = 'answered' AND delivered_at IS NULL))",
  task_inbox: "state = 'open'",
} as const;

/** Moves what `MOVES_ALONG` names, of one project when given; returns how many rows. What is finished, and what helpers did, stays where it happened. */
export function moveOpenWork(db: Database, from: string, to: string, project?: string): number {
  return db.transaction(() => Object.entries(MOVES_ALONG).reduce((n, [table, where]) =>
    n + db.run(`UPDATE ${table} SET manager_id = ? WHERE manager_id = ? AND ${where}${project === undefined ? "" : " AND project = ?"}`, [to, from, ...(project === undefined ? [] : [project])]).changes, 0)).immediate();
}
