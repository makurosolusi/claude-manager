import { readBeats } from "../policy/heartbeat.ts";
import { runningFilePath } from "../policy/worker.governor.ts";
import type { Rec } from "./workers.rec.ts";
import { writeWorkersJson } from "./workers.unsafe.ts";

// The last-seen times of one manager's running workers, as `host/workers/<managerId>.running.json` for the Agent-launch
// governor hook (policy/worker.governor.ts). A file of its own: the workers file is a contract of the unsafe/drain hooks.

/** Times are rounded down to this, so a busy worker rewrites the file once a minute, not on every event. */
const ROUND_MS = 60_000;
const LIVE = new Set(["running", "stopping"]);

/** Last event or heartbeat of each of the manager's own live workers (nested ones are their parent's business). */
function lastSeen(recs: Iterable<Rec>, managerId: string, now: number): { id: string; t: number }[] {
  const live = [...recs].filter((r) => LIVE.has(r.status) && !r.parent);
  // The heartbeat dir is only read for a worker whose events went quiet (a long shell command).
  const beats = live.some((r) => now - r.activeAt >= ROUND_MS) ? readBeats(managerId) : null;
  return live.map((r) => {
    const beat = r.agentId ? beats?.get(r.agentId)?.ts ?? 0 : 0;
    // The Agent tool_use id lets the governor leave out the very launch it is checking.
    return { id: r.toolUseId, t: Math.floor(Math.max(r.activeAt, beat) / ROUND_MS) * ROUND_MS };
  });
}

/** Writes the file (or removes it when none run) only when the list changed. */
export class RunningFileSync {
  private written = "";

  constructor(private readonly managerId: string, private readonly write: (path: string, data: unknown) => void = writeWorkersJson) {}

  sync(recs: Iterable<Rec>, now: number): void {
    const running = lastSeen(recs, this.managerId, now);
    const key = JSON.stringify(running);
    if (key === this.written || (!running.length && !this.written)) return;
    this.write(runningFilePath(this.managerId), running.length ? { running } : null);
    this.written = running.length ? key : "";
  }

  remove(): void {
    this.write(runningFilePath(this.managerId), null);
    this.written = "";
  }
}
