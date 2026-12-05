import { statSync } from "node:fs";
import { loadConfig } from "../config/config.store.ts";
import { winProcess } from "../machine/process.list.win.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import { DEFAULT_DASHBOARD_PORT } from "../server/dashboard.api.ts";
import { listDashboards, unregisterDashboard, type DashboardEntry } from "../server/dashboard.registry.ts";
import type { SyncMeta } from "../server/dashboard.types.ts";

export const ORPHANS_INTERVAL_MS = 60_000;
/** An agent's dashboard is left over once its session has written nothing for this long. */
export const AGENT_IDLE_MS = 30 * 60_000;
export const KILL_GRACE_MS = 3_000;

export interface OrphansDeps {
  /** `ps -o command= -p <pid>`, or null when the pid is gone. */
  ps: (pid: number) => string | null;
  kill: (pid: number, signal: NodeJS.Signals | 0) => void;
  now: () => number;
  /** mtime (ms) of the session's transcript, or null when none is found. */
  transcriptMtime: (sessionId: string) => number | null;
  /** Ports that belong to the owner's dashboard; never touched. */
  ownerPorts: () => Promise<number[]>;
  sleep: (ms: number) => Promise<void>;
  list: () => DashboardEntry[];
  remove: (pid: number) => void;
}

/** Windows has no `ps`: Win32_Process instead. A failed listing throws, so the caller kills nothing on a guess. */
function psCommand(pid: number): string | null {
  if (process.platform === "win32") return winProcess(pid)?.command || null;
  const r = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
  const out = r.stdout.toString().trim();
  return r.exitCode === 0 && out ? out : null;
}

function transcriptMtime(sessionId: string): number | null {
  const path = findTranscript(sessionId);
  return path ? statSync(path).mtimeMs : null;
}

const DEFAULTS: OrphansDeps = {
  ps: psCommand,
  kill: (pid, signal) => process.kill(pid, signal),
  now: Date.now,
  transcriptMtime,
  ownerPorts: async () => [...new Set([(await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT, DEFAULT_DASHBOARD_PORT])],
  sleep: Bun.sleep,
  list: listDashboards,
  remove: unregisterDashboard,
};

/** True when signal 0 reaches `pid`; EPERM still means it exists. */
function isAlive(kill: OrphansDeps["kill"], pid: number): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw new Error(`probe pid ${pid}: ${(err as Error).message}`, { cause: err });
  }
}

/** The pid still runs a claude-manager dashboard (guards against a recycled pid). */
export const isDashboardCommand = (cmd: string | null): boolean => !!cmd && /claude-manager|src\/cli\.ts/.test(cmd) && /\bdashboard\b/.test(cmd);

/**
 * Why `e` is a left-over agent dashboard to kill, or null. Assumes the pid is alive and is a dashboard.
 * Only an idle session transcript counts: an age rule would kill a dashboard its session still uses (an owner dashboard
 * started inside Claude on a non-config port), and with no transcript we cannot tell, so we leave it alone.
 */
function leftoverReason(e: DashboardEntry, d: OrphansDeps, now: number): string | null {
  const mtime = d.transcriptMtime(e.agentSession!);
  if (mtime !== null && now - mtime >= AGENT_IDLE_MS) return `session idle ${Math.round((now - mtime) / 60_000)} min`;
  return null;
}

async function terminate(pid: number, d: OrphansDeps): Promise<void> {
  d.kill(pid, "SIGTERM");
  await d.sleep(KILL_GRACE_MS);
  // The pid may have exited and been reused during the grace period: SIGKILL only what `ps` still shows as a dashboard.
  if (isAlive(d.kill, pid) && isDashboardCommand(d.ps(pid))) d.kill(pid, "SIGKILL");
}

/**
 * Stops dashboards an agent started for QA and left running: only registry entries with an agent session, another live
 * pid that `ps` still shows as a dashboard, off the owner's port, and idle/old (see the constants). Drops entries whose
 * pid is dead. Skipped read-only. Never throws: returns one warning per kill or failure.
 */
export async function orphansTick(readOnly: boolean, deps: Partial<OrphansDeps> = {}): Promise<string[]> {
  if (readOnly) return [];
  const d = { ...DEFAULTS, ...deps };
  const warnings: string[] = [];
  try {
    const owner = await d.ownerPorts();
    for (const e of d.list()) {
      if (e.pid === process.pid) continue;
      try {
        if (!isAlive(d.kill, e.pid)) {
          d.remove(e.pid);
          continue;
        }
        if (!e.agentSession || owner.includes(e.port) || !isDashboardCommand(d.ps(e.pid))) continue;
        const why = leftoverReason(e, d, d.now());
        if (!why) continue;
        await terminate(e.pid, d);
        d.remove(e.pid);
        const msg = `stopped left-over agent dashboard pid ${e.pid} on port ${e.port} (${why})`;
        console.log(`dashboard: ${msg}`);
        warnings.push(msg);
      } catch (err) {
        warnings.push(`left-over dashboard pid ${e.pid}: ${(err as Error).message}`);
      }
    }
  } catch (err) {
    warnings.push(`left-over dashboards: ${(err as Error).message}`);
  }
  return warnings;
}

/** Runs `orphansTick` every ORPHANS_INTERVAL_MS, adding its warnings to /api/meta. Null read-only (nothing to run). */
export function startOrphansLoop(state: SyncMeta, readOnly: boolean): ReturnType<typeof setInterval> | null {
  if (readOnly) return null;
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const warnings = await orphansTick(false);
      if (warnings.length) state.warnings = [...state.warnings, ...warnings];
    } finally {
      running = false;
    }
  }, ORPHANS_INTERVAL_MS);
}
