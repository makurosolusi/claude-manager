import { workerHealth, type Beat } from "../policy/heartbeat.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { WAIT_DEAD_GRACE_MS } from "./watchdog.rules.ts";

// Who waits on whom inside one manager: manager → worker and parent worker → nested worker (registry), worker → shell
// (its heartbeat says a foreground shell is running). Pure.
// wait-cycle is cut: no manager → manager wait edge exists to read (nodes and peer messages record none), and a
// manager → worker → nested tree cannot cycle. wait-dead stays.

const RUNNING = new Set(["running", "stopping"]);

/** A worker the registry lists as running though its own stop beat (or a 6 h old beat) says it has ended. */
export interface DeadWait { waiter: string; target: WorkerView; endedAt: number }

export interface WaitGraph {
  edges: { from: string; to: string }[];
  dead: DeadWait[];
  /** What each running worker waits on, by agent id: its live nested workers' names, or "shell". */
  waitsOn: Map<string, string>;
}

/** True when the worker's last beat says it ended at least WAIT_DEAD_GRACE_MS ago. */
function deadSince(b: Beat | undefined, now: number): number | null {
  if (!b) return null;
  const s = workerHealth(b, now).state;
  return (s === "done" && now - b.ts >= WAIT_DEAD_GRACE_MS) || s === "ended" ? b.ts : null;
}

/** The wait graph of manager `managerId` from its workers and their beats at `now`. */
export function waitGraph(managerId: string, views: WorkerView[], beats: Map<string, Beat>, now: number): WaitGraph {
  const running = views.filter((w) => RUNNING.has(w.status));
  const byCall = new Map(running.filter((w) => w.toolUseId).map((w) => [w.toolUseId!, w]));
  const label = (w: WorkerView) => w.name || w.type;
  const edges: WaitGraph["edges"] = [];
  const dead: DeadWait[] = [];
  const kids = new Map<string, string[]>();
  for (const w of running) {
    const id = w.agentId ?? w.taskId;
    const parent = w.parentToolUseId ? byCall.get(w.parentToolUseId) : undefined;
    const waiter = parent ? (parent.agentId ?? parent.taskId) : managerId;
    edges.push({ from: waiter, to: id });
    const endedAt = w.agentId ? deadSince(beats.get(w.agentId), now) : null;
    if (endedAt !== null) dead.push({ waiter, target: w, endedAt });
    else if (parent) kids.set(waiter, [...(kids.get(waiter) ?? []), label(w)]);
  }
  const waitsOn = new Map<string, string>();
  for (const w of running) {
    if (!w.agentId) continue;
    const children = kids.get(w.agentId);
    const b = beats.get(w.agentId);
    if (children?.length) waitsOn.set(w.agentId, children.join(", "));
    else if (b && workerHealth(b, now).state === "waiting-shell") {
      waitsOn.set(w.agentId, "shell");
      edges.push({ from: w.agentId, to: "shell" });
    }
  }
  return { edges, dead, waitsOn };
}
