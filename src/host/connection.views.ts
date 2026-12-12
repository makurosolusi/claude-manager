import { basename } from "node:path";
import type { ConnUsedBy } from "../claude/connections.types.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import type { ConnectionFacts } from "./health.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import type { WorkerView } from "./workers.types.ts";

// What the host shows about connections per manager (health facts) and per entry (`connections.usedBy`). Read only.

/** Facts for `connectionHealth`: the stamped entry's health, whether the stamp is stale, the next pick. */
export function connectionFacts(port: ConnectionsPort, rec: ManagerRecord, now: Date, hostEnvIgnored: string[] = []): ConnectionFacts {
  const conn = rec.conn;
  const entry = conn?.id ? port.list().entries.find((e) => e.id === conn.id) ?? null : null;
  const listed = conn?.source === "list" || conn?.source === "login";
  const pick = port.pick(now);
  return {
    entry: entry ? port.health(entry, now) : null,
    stale: !!conn?.id && listed && (!entry || port.fp(entry) !== conn.fp),
    next: pick.entry?.name ?? null,
    waitUntil: pick.entry ? null : pick.waitUntil,
    hostEnvIgnored,
  };
}

/** Per listed entry: the running managers and workers on it, and whether the next spawn picks it (`host`). */
export function connectionsUsedBy(port: ConnectionsPort, managers: ManagerRecord[], workersOf: (id: string) => WorkerView[], now: Date): Record<string, ConnUsedBy> {
  const next = port.pick(now).entry?.id ?? null;
  const running = managers.filter((m) => m.pid !== null);
  const out: Record<string, ConnUsedBy> = {};
  for (const e of port.list().entries) {
    const ms = running.filter((m) => m.conn?.id === e.id);
    out[e.id] = {
      host: e.id === next,
      managers: ms.map((m) => ({ id: m.id, name: m.name ?? basename(m.cwd) })),
      workers: ms.flatMap((m) => workersOf(m.id).map((w) => ({ id: w.taskId, name: w.name ?? w.type, managerId: m.id }))),
    };
  }
  return out;
}

const RUNNING = new Set(["running", "stopping"]);

/** Running workers of a manager (an unknown list is logged and empty). */
export function runningWorkers(reg: Pick<ManagerRegistry, "workerControl">, managerId: string, log: (line: string) => void): WorkerView[] {
  try {
    return reg.workerControl(managerId).workers.list().filter((w) => RUNNING.has(w.status));
  } catch (err) {
    log(`manager ${managerId}: workers unknown for the connection view: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
