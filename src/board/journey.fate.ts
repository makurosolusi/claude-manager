import type { Database } from "bun:sqlite";
import { getTask } from "../tasks/tasks.store.ts";
import type { InboxState } from "../tasks/tasks.types.ts";
import { fateOf, viewOf } from "./journey.build.ts";
import { costRefsOf } from "./journey.cost.ts";
import { requestReader, type JourneyChat } from "./journey.host.ts";
import { FATES_MAX, type FateState, type MessageFate, type MessageRef } from "./journey.types.ts";

/** What became of the owner's newest messages that are a request, oldest first. A question, a "yes" or a message without a record is not in it. */
export function buildFates(db: Database, managerId: string, chat: JourneyChat, now = Date.now()): MessageFate[] {
  const rows = db.query<MessageRef & { state: InboxState; taskId: number | null }, [string, number]>(`SELECT msg_uuid AS uuid, at, state, task_id AS taskId FROM task_inbox
    WHERE manager_id = ? AND channel <> 'backfill' AND state IN ('open','filed','merged') ORDER BY id DESC LIMIT ?`).all(managerId, FATES_MAX);
  if (!rows.length) return [];
  const read = requestReader(db, managerId, chat, now);
  const known = new Map<number, FateState>();
  const out: MessageFate[] = [];
  for (const { uuid, at, state, taskId } of rows) {
    if (state === "open") { out.push({ uuid, at, state: "unfiled" }); continue; }
    if (taskId === null) continue;
    const before = known.get(taskId);
    if (before) { out.push({ uuid, at, state: before, task: taskId }); continue; }
    const request = getTask(db, taskId);
    if (!request) continue;
    const fate = fateOf(request, viewOf(read(request)));
    known.set(taskId, fate);
    // The cost is said once, under his newest message on it, when the work is over: the card says it while it runs.
    const costRefs = fate === "done" || fate === "checking" ? costRefsOf(db, managerId, chat.sessions ?? [managerId], request) : undefined;
    out.push({ uuid, at, state: fate, task: taskId, ...(costRefs ? { costRefs } : {}) });
  }
  return out.reverse();
}
