import type { Database } from "bun:sqlite";
import type { Task } from "../tasks/tasks.types.ts";
import type { CostRefs, MessageRef } from "./journey.types.ts";

// Where the cost of a request is recorded, from tasks.db alone; the dashboard server adds the prices (src/server/request.cost.ts).

/** A window that has not ended yet. */
const OPEN_END = Number.MAX_SAFE_INTEGER;
/** The tasks of one request: itself and its steps. */
const OWN = "SELECT id FROM tasks WHERE id = $id OR parent_id = $id";

type Request = Pick<Task, "id" | "status" | "doneAt">;

/**
 * The helpers of a request and the messages its turns are found by: from each one filed on it to his next one. Undefined when it
 * cannot be told: a run without an agent id has no prices to find, and without a message of his no turn is known to be its own.
 * Undefined too (one log line) when the read fails: a request loses its cost, never its card.
 */
export function costRefsOf(db: Database, managerId: string, sessions: string[], request: Request, log: (line: string) => void = console.error): CostRefs | undefined {
  try {
    return readCostRefs(db, managerId, sessions, request);
  } catch (err) {
    log(`board: no cost for request T-${request.id} of manager ${managerId}: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

// The databases are opened `strict`, so named parameters are bound by keys without the `$` of the SQL.
function readCostRefs(db: Database, managerId: string, sessions: string[], request: Request): CostRefs | undefined {
  const id = request.id;
  const runs = db.query<{ agentId: string | null; elsewhere: number }, { id: number }>(`SELECT DISTINCT r.agent_id AS agentId,
    EXISTS (SELECT 1 FROM task_runs o WHERE o.agent_id = r.agent_id AND o.task_id NOT IN (${OWN})) AS elsewhere FROM task_runs r WHERE r.task_id IN (${OWN})`).all({ id });
  if (runs.some((r) => !r.agentId)) return undefined;
  const mine = `state IN ('filed','merged') AND task_id IN (${OWN})`;
  const messages = db.query<MessageRef & { own: number }, { id: number; m: string }>(`SELECT msg_uuid AS uuid, at, ${mine} AS own FROM task_inbox
    WHERE manager_id = $m AND id >= (SELECT MIN(id) FROM task_inbox WHERE manager_id = $m AND ${mine}) ORDER BY id`).all({ id, m: managerId }).map((m) => ({ ...m, own: m.own === 1 }));
  if (!messages.length) return undefined;
  const endedAt = request.status === "done" ? request.doneAt : null;
  // While a helper of another task ran, the chat's turns dealt with that one too.
  const beside = db.query<{ hit: number }, { id: number; m: string; from: number; to: number }>(`SELECT EXISTS (SELECT 1 FROM task_runs
    WHERE manager_id = $m AND task_id NOT IN (${OWN}) AND started_at < $to AND COALESCE(ended_at, ${OPEN_END}) > $from) AS hit`);
  const shared = runs.some((r) => r.elsewhere)
    || messages.some((m, i) => m.own && beside.get({ id, m: managerId, from: m.at, to:Math.min(messages[i + 1]?.at ?? OPEN_END, endedAt ?? OPEN_END) })!.hit > 0);
  return { sessions, agentIds: runs.map((r) => r.agentId!), helpers: runs.length, messages, endedAt, shared };
}
