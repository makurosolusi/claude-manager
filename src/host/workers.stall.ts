import { readBeats, workerHealth } from "../policy/heartbeat.ts";
import { stallText } from "./workers.text.ts";

// The host's stall tick: a manager whose worker went silent gets one note per silence, not one per tick.

export const STALL_INTERVAL_MS = 60_000;
/** The beat dirs are swept at most this often from the tick. */
export const SWEEP_INTERVAL_MS = 3_600_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface StallDeps {
  /** Ids of the live managers. */
  managers: () => string[];
  /** Agent ids of the manager's workers still running (`WorkerRegistry` live): a dead worker's last beat never warns. */
  live: (managerId: string) => ReadonlySet<string>;
  /** `workerControl(id).note`: sent now when the manager is idle, else queued ahead of its next turn. */
  note: (managerId: string, text: string) => Promise<unknown>;
  /** Removes beat dirs idle for over 24 h; called at most once per SWEEP_INTERVAL_MS. */
  sweep?: (now: number) => void;
  log: (line: string) => void;
  now?: () => number;
}

/** Returns the tick; it remembers the beat `ts` it warned about per worker, so a worker is warned once per episode. */
export function stallTicker(d: StallDeps): () => Promise<void> {
  const warned = new Map<string, number>(); // `${managerId}/${agentId}` -> beat ts
  let sweptAt = -Infinity;
  return async () => {
    const now = (d.now ?? Date.now)();
    if (d.sweep && now - sweptAt >= SWEEP_INTERVAL_MS) {
      sweptAt = now;
      try {
        d.sweep(now);
      } catch (err) {
        d.log(`heartbeat sweep failed: ${msg(err)}`);
      }
    }
    const open = new Set<string>(); // workers with a live record and a beat that is not done: the only ones `warned` keeps
    for (const id of d.managers()) {
      const live = d.live(id);
      const fresh = [...readBeats(id)].flatMap(([agentId, b]) => {
        if (!live.has(agentId)) return [];
        const h = workerHealth(b, now);
        if (h.state !== "done" && h.state !== "ended") open.add(`${id}/${agentId}`);
        return h.state === "stalled" && warned.get(`${id}/${agentId}`) !== b.ts ? [{ agentId, type: b.type, idleMs: h.idleMs, ts: b.ts, ...(b.tool ? { tool: b.tool } : {}) }] : [];
      });
      if (!fresh.length) continue;
      try {
        await d.note(id, stallText(fresh));
        for (const w of fresh) warned.set(`${id}/${w.agentId}`, w.ts); // only after the note went out: a failure retries next tick
      } catch (err) {
        d.log(`stall note to manager ${id} failed (retrying next tick): ${msg(err)}`);
      }
    }
    for (const k of warned.keys()) if (!open.has(k)) warned.delete(k);
  };
}
