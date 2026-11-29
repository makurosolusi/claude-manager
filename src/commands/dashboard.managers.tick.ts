import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { brainQueueFile } from "../brain/brain.paths.ts";
import { ensureHost } from "../host/host.ensure.ts";
import { loadState } from "../host/host.state.ts";
import { watcherTick } from "./dashboard.watcher.tick.ts";

export interface ManagersTickDeps {
  ensure: typeof ensureHost;
  /** Managers in host/state.json. */
  managerCount: () => number;
  /** True when terminal managers' hooks queued brain checkpoints (`brain/queue.jsonl` is non-empty). */
  brainQueued: () => boolean;
  watcher: (db: Database, now: Date) => Promise<{ warning?: string }>;
}

const DEFAULTS: ManagersTickDeps = {
  ensure: ensureHost,
  managerCount: () => loadState().managers.length,
  brainQueued: () => (statSync(brainQueueFile(), { throwIfNoEntry: false })?.size ?? 0) > 0,
  watcher: watcherTick,
};

/** The "stopped by owner" info line is logged once per stop, not every tick. */
let noted = false;

/** Forgets the "stopped by owner" note so the next stopped tick logs again (tests share one process across files). */
export function resetStoppedNote(): void {
  noted = false;
}

/**
 * Sync-loop step for managers (PLAN/10 §4.1): keeps the host running, then runs the policy watcher through it. Only when
 * the host is in use (managers in its state, or brain checkpoints queued by hooks): a user who never touches managers,
 * or who only opens the dashboard (the nav badge socket is a client too), never gets a host spawned. A host the owner stopped stays stopped. Skipped read-only
 * (§15 item 11). Never throws; trouble comes back as one sync warning.
 */
export async function managersTick(db: Database, readOnly: boolean, now = new Date(), deps: Partial<ManagersTickDeps> = {}): Promise<string | null> {
  const d = { ...DEFAULTS, ...deps };
  if (readOnly) return null;
  try {
    if (d.managerCount() === 0 && !d.brainQueued()) return null;
    const r = await d.ensure({ allowStart: true, explicit: false });
    if (r.stoppedByOwner) {
      if (!noted) console.log("dashboard: managers host stopped by owner; start it from the Managers page or `claude-manager host start`");
      noted = true;
      return null;
    }
    noted = false;
    if (r.started) console.log(`dashboard: managers host restarted (pid ${r.pid})`);
    return (await d.watcher(db, now)).warning ?? null;
  } catch (err) {
    return `managers host: ${(err as Error).message}`;
  }
}
