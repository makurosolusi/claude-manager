import pkg from "../../package.json" with { type: "json" };
import { nodeClaudeState } from "./nodes.auth.ts";
import { nodesDir, openNodesDb } from "./nodes.db.ts";
import { freeDiskBytes } from "./nodes.disk.ts";
import { nodeManagers, nodeTasks } from "./nodes.managers.ts";
import { listedAck } from "./nodes.outbox.ts";
import type { readRole } from "./nodes.role.ts";
import { PROTOCOL } from "./nodes.types.ts";
import { localDashboard } from "./remotes.service.ts";

/** What `nodes status` reports: the node's identity, outbox counts, followers, Claude sign-in and local managers. */
export async function nodeStatus(role: ReturnType<typeof readRole>) {
  const db = openNodesDb();
  try {
    const one = <T>(sql: string) => db.query<T, []>(sql).get()!;
    const meta = (k: string) => db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(k)?.value ?? null;
    const maxAck = listedAck(db);
    const total = one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox").n;
    const undelivered = db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM outbox WHERE rowid > ?").get(maxAck)!.n;
    const followers = db.query("SELECT principalId, ackedRowid, lastSeenAt FROM followers").all();
    const [managers, tasks] = await Promise.all([nodeManagers(), nodeTasks()]);
    const data = {
      protocol: PROTOCOL, nodeVersion: pkg.version, instanceId: meta("instanceId"), role: role?.role ?? null, nodeName: role?.nodeName ?? null,
      principals: role?.principals ?? [], unattended: role ? role.unattended !== false : null, freeDiskBytes: freeDiskBytes(nodesDir()), outbox: { total, undelivered }, followers,
      ...(await nodeClaudeState()), dashboard: await localDashboard(), managers, tasks,
    };
    return { data, total, undelivered };
  } finally {
    db.close();
  }
}
