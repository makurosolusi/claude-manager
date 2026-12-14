import pkg from "../../package.json" with { type: "json" };
import { queueStatus, readQueueStatus } from "../feedback/feedback.status.ts";
import { nodeClaudeState } from "./nodes.auth.ts";
import { nodesDir, openNodesDb } from "./nodes.db.ts";
import { freeDiskBytes } from "./nodes.disk.ts";
import { nodeManagers, nodeTasks } from "./nodes.managers.ts";
import { listedAck } from "./nodes.outbox.ts";
import type { readRole } from "./nodes.role.ts";
import { PROTOCOL } from "./nodes.types.ts";
import { localDashboard } from "./remotes.service.ts";

/**
 * The feedback queue for `nodes status`; an error text when it cannot be read, so a broken queue never fails the status call.
 * The vault is read (for the "no-token" reason) only when something waits: an empty queue needs no keychain call.
 */
async function feedbackQueue() {
  try {
    const queue = queueStatus(true);
    return queue.waiting > 0 ? await readQueueStatus() : queue;
  } catch (err) {
    return { error: `feedback queue unreadable: ${(err as Error).message}` };
  }
}

/** What `nodes status` reports: the node's identity, outbox counts, followers, Claude sign-in, local managers and the feedback queue. */
export async function nodeStatus(role: ReturnType<typeof readRole>) {
  const db = openNodesDb();
  try {
    const one = <T>(sql: string) => db.query<T, []>(sql).get()!;
    const meta = (k: string) => db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(k)?.value ?? null;
    const maxAck = listedAck(db);
    const total = one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox").n;
    const undelivered = db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM outbox WHERE rowid > ?").get(maxAck)!.n;
    const followers = db.query("SELECT principalId, ackedRowid, lastSeenAt FROM followers").all();
    const [managers, tasks, feedback] = await Promise.all([nodeManagers(), nodeTasks(), feedbackQueue()]);
    const data = {
      protocol: PROTOCOL, nodeVersion: pkg.version, instanceId: meta("instanceId"), role: role?.role ?? null, nodeName: role?.nodeName ?? null,
      principals: role?.principals ?? [], unattended: role ? role.unattended !== false : null, freeDiskBytes: freeDiskBytes(nodesDir()), outbox: { total, undelivered }, followers,
      ...(await nodeClaudeState()), dashboard: await localDashboard(), managers, tasks,
      feedback, feedbackToken: true, // feedbackToken: this release has `nodes feedback-token` (Apply to all remotes)
    };
    return { data, total, undelivered };
  } finally {
    db.close();
  }
}
