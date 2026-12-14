import type { Database } from "bun:sqlite";
import { HostDownError } from "../host/host.client.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { runningWorkers } from "./managers.service.ts";
import type { HostCaller } from "./workspace.http.ts";

// Why a chat cannot be deleted right now: a turn or workers running, or activity a moment ago (it may be open in a terminal).

/** A chat active within this long may still be open in a terminal, so it is not deleted. */
const RECENT_MS = 2 * 60_000;
/** Statuses with a turn in flight (a chat waiting on an approval counts: its turn is not over). */
const RUNNING = new Set(["starting", "working", "needs_you"]);

/** The Claude session a manager runs: its own id until `/clear` starts another. */
export const sessionOf = (m: ManagerRecord): string => m.sessionId ?? m.id;

/** Live managers from the host; a stopped host means none (nothing can be running then). */
export async function liveManagers(call: HostCaller): Promise<ManagerRecord[]> {
  try {
    return ((await call({ verb: "list", args: {} })) as { managers: ManagerRecord[] }).managers;
  } catch (err) {
    if (err instanceof HostDownError) return [];
    throw err;
  }
}

/** Why each running chat of `ids` cannot be deleted (id → reason); empty when all can. */
export function runningReasons(managers: readonly ManagerRecord[], ids: readonly string[], now = Date.now()): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of managers) {
    const id = [m.id, m.sessionId].find((x) => x !== undefined && ids.includes(x));
    if (id === undefined) continue;
    const workers = runningWorkers(sessionOf(m), now);
    if (RUNNING.has(m.status)) out.set(id, m.status === "needs_you" ? "it is waiting for you" : "it is working");
    else if (workers > 0) out.set(id, `${workers} worker${workers === 1 ? " is" : "s are"} still running`);
  }
  return out;
}

/** Running reasons plus chats active in the last RECENT_MS, for the ids of one delete (empty ids ask the host nothing). */
export async function busyReasons(db: Database, call: HostCaller, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const busy = runningReasons(await liveManagers(call), ids);
  const recent = db.query<{ id: string }, [string, string]>("SELECT s.id FROM sessions s WHERE s.id IN (SELECT value FROM json_each(?)) AND s.last_ts > ?").all(JSON.stringify(ids), new Date(Date.now() - RECENT_MS).toISOString());
  for (const r of recent) if (!busy.has(r.id)) busy.set(r.id, "it was active a moment ago and may be open in a terminal");
  return busy;
}
