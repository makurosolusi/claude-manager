import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import { brainQueueFile } from "../brain/brain.paths.ts";
import { ensureHost, isHostProcess, isStoppedByOwner } from "../host/host.ensure.ts";
import { BACKGROUND_RESTART, restartHostReport, restartLine, type RestartOutcome } from "../host/host.restart.ts";
import { restartingNow } from "../host/host.restart.files.ts";
import { loadState, readPid } from "../host/host.state.ts";
import { heldBack } from "../machine/mac.limit.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { watcherTick } from "./dashboard.watcher.tick.ts";

export interface ManagersTickDeps {
  ensure: typeof ensureHost;
  /** Managers in host/state.json. */
  managerCount: () => number;
  /** True when terminal managers' hooks queued brain checkpoints (`brain/queue.jsonl` is non-empty). */
  brainQueued: () => boolean;
  watcher: (db: Database, now: Date) => Promise<{ warning?: string }>;
  /** The living process host.pid names; cheap, it is read at every tick. */
  hostPid: () => number | null;
  /** Is that really the host? Runs `ps`, so it is asked once per pid. */
  isHost: (pid: number) => boolean;
  /** True when macOS holds the process back (`heldBack`). */
  heldBack: (pid: number) => boolean;
  /** Null when no host ran, or the owner stopped it meanwhile. */
  restart: () => Promise<RestartOutcome | null>;
}

const DEFAULTS: ManagersTickDeps = {
  ensure: ensureHost,
  managerCount: () => loadState().managers.length,
  brainQueued: () => (statSync(brainQueueFile(), { throwIfNoEntry: false })?.size ?? 0) > 0,
  watcher: watcherTick,
  hostPid: () => {
    const pid = readPid();
    return pid !== null && pidAlive(pid) ? pid : null;
  },
  isHost: (pid) => isHostProcess(pid),
  heldBack,
  restart: () => restartHostReport(BACKGROUND_RESTART),
};

/** The host process already looked at for the macOS limit: each one is looked at once. */
let looked: number | null = null;

/** Tests share one process across files. */
export function resetLookedHost(): void {
  looked = null;
}

/**
 * A host started under macOS's limit keeps it for life, so a free dashboard starts it anew. A limited dashboard would
 * hand the limit on: it does nothing and remembers nothing.
 */
async function freeHost(d: ManagersTickDeps): Promise<void> {
  if (restartingNow()) return;
  const pid = d.hostPid();
  if (pid === null || pid === looked || d.heldBack(process.pid)) return;
  looked = pid;
  // A restart starts a host, so one the owner stopped (maybe still ending) is left alone.
  if (!d.isHost(pid) || isStoppedByOwner() || !d.heldBack(pid)) return;
  const r = await d.restart();
  if (!r) return;
  looked = r.pid; // started by this free dashboard
  console.log(`dashboard: managers host started anew without the old macOS limit (pid ${r.pid}): ${restartLine(r.report)}`);
}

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
    await freeHost(d); // before the "no managers" return: a running host keeps the limit with or without them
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
