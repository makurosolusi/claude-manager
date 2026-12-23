import type { Database } from "bun:sqlite";
import type { Task } from "../tasks/tasks.types.ts";
import type { CostRefs, MessageRef } from "./journey.types.ts";

// Where the cost of a request is recorded, from tasks.db alone; the dashboard server adds the prices (src/server/request.cost.ts).

/** A window that has not ended yet. */
const OPEN_END = Number.MAX_SAFE_INTEGER;
/** The tasks of one request: itself and its steps. */
const OWN = "SELECT id FROM tasks WHERE id = $id OR parent_id = $id";

/** His message in this chat after row `id`, whatever became of it: the chat's turns are for that one from there. */
const messageAfter = (db: Database, managerId: string, id: number): MessageRef | null =>
  db.query<MessageRef, [string, number]>("SELECT msg_uuid AS uuid, at FROM task_inbox WHERE manager_id = ? AND id > ? ORDER BY id LIMIT 1").get(managerId, id);

/**
 * The helpers of a request and the chat's turns on it: from each of his messages filed on it to his next one. Undefined when it
 * cannot be told: a run without an agent id has no prices to find, and without a message of his no turn is known to be its own.
 */
export function costRefsOf(db: Database, managerId: string, sessions: string[], request: Pick<Task, "id" | "status" | "doneAt">): CostRefs | undefined {
  const $id = request.id;
  const runs = db.query<{ agentId: string | null; elsewhere: number }, { $id: number }>(`SELECT DISTINCT r.agent_id AS agentId,
    EXISTS (SELECT 1 FROM task_runs o WHERE o.agent_id = r.agent_id AND o.task_id NOT IN (${OWN})) AS elsewhere FROM task_runs r WHERE r.task_id IN (${OWN})`).all({ $id });
  if (runs.some((r) => !r.agentId)) return undefined;
  const turns = db.query<MessageRef & { id: number }, { $id: number; $m: string }>(`SELECT id, msg_uuid AS uuid, at FROM task_inbox
    WHERE manager_id = $m AND state IN ('filed','merged') AND task_id IN (${OWN}) ORDER BY id`).all({ $id, $m: managerId })
    .map(({ id, ...m }) => ({ ...m, next: messageAfter(db, managerId, id) }));
  if (!turns.length) return undefined;
  const endedAt = request.status === "done" ? request.doneAt : null;
  // While a helper of another task ran, the chat's turns dealt with that one too.
  const beside = db.query<{ hit: number }, { $id: number; $m: string; $from: number; $to: number }>(`SELECT EXISTS (SELECT 1 FROM task_runs
    WHERE manager_id = $m AND task_id NOT IN (${OWN}) AND started_at < $to AND COALESCE(ended_at, ${OPEN_END}) > $from) AS hit`);
  const shared = runs.some((r) => r.elsewhere) || turns.some((t) => beside.get({ $id, $m: managerId, $from: t.at, $to: Math.min(t.next?.at ?? OPEN_END, endedAt ?? OPEN_END) })!.hit > 0);
  return { sessions, agentIds: runs.map((r) => r.agentId!), helpers: runs.length, turns, endedAt, shared };
}
