import { pingHost } from "../host/host.client.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { RestartReport } from "../host/host.handoff.types.ts";
import { restartHostReport, restartLine } from "../host/host.restart.ts";
import { readLastRestart, restartingNow, type LastRestart } from "../host/host.restart.files.ts";
import { defaultDeps } from "../service/service.manager.ts";
import { callerOfRequest } from "./access.guard.ts";
import { isLocal } from "./claude.auth.api.ts";
import { pendingDashboardUpdate, type DashboardUpdate } from "./dashboard.update.ts";
import { shells } from "./workspace.shells.ts";

// POST /api/managers/host/restart starts an engine restart in the background and answers 202 at once; GET of the same
// path reports how it went (with the restart report), whether any restart is in flight (also one the CLI started), and
// whether install left a dashboard update waiting on open terminals. The System card polls it.

/** Where the last restart from the dashboard stands. `idle` = none since this dashboard started. */
export interface RestartStatus {
  state: "idle" | "restarting" | "done" | "failed";
  at: string | null;
  pid?: number;
  error?: string;
  /** What the restart kept, resumed and lost; absent when no host was running (one was started). */
  report?: RestartReport;
  /** The report in one line: "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0". */
  line?: string;
}

/** GET: the last dashboard restart plus the live picture. */
export interface RestartView extends RestartStatus {
  /** A host restart is in flight right now (the `restarting` marker), from here or from the CLI. */
  hostRestarting: boolean;
  /** Workspace terminals running in this dashboard (a dashboard restart closes them). */
  openShells: number;
  /** An OS service supervises this dashboard, so it can restart itself. */
  supervised: boolean;
  /** Install updated the engine but left this dashboard running for the open terminals. */
  update: DashboardUpdate | null;
}

const FORBIDDEN = 403;
let current: RestartStatus = { state: "idle", at: null };

/** The restart itself; tests replace it. A host that was not running is started instead. */
export const restartDeps = {
  restart: async (): Promise<{ pid: number; report?: RestartReport }> => (await restartHostReport()) ?? { pid: (await ensureHost({ allowStart: true, explicit: true })).pid },
};

export const restartStatus = (): RestartStatus => current;

/** The last restart saved by whoever ran it (`host restart`, install, this dashboard); a broken file is logged and skipped. */
function lastRestart(): LastRestart | null {
  try {
    return readLastRestart();
  } catch (err) {
    console.warn(`dashboard: ${(err as Error).message}`);
    return null;
  }
}

/** This dashboard's own restart, or the saved one when that is newer (a restart from the terminal or install). */
function latest(last: LastRestart | null): RestartStatus {
  if (!last || current.state === "restarting" || (current.at !== null && Date.parse(last.at) < Date.parse(current.at))) return current;
  return { state: "done", at: last.at, pid: last.pid, report: last.report, line: restartLine(last.report) };
}

/** The GET answer; `live` is injectable for tests. */
export function restartView(live = { restarting: restartingNow, openShells: () => shells.openCount(), supervised: () => defaultDeps(true).supervised, update: () => pendingDashboardUpdate(), last: lastRestart }): RestartView {
  return { ...latest(live.last()), hostRestarting: live.restarting(), openShells: live.openShells(), supervised: live.supervised(), update: live.update() };
}

/** Forgets the last restart (tests share one process). */
export const resetRestartStatus = (): void => { current = { state: "idle", at: null }; };

/**
 * Who may restart: the owner's page on this computer only. A paired phone or a proxied request is refused, and so is an
 * agent: an in-process caller marked as a manager is one of the host's own chats. An HTTP request from a chat can't pass
 * checkWrite: it has no page token.
 */
export function refuseRestart(req: Request, port: number): Response | null {
  if (!isLocal(req, new URL(req.url), port)) return Response.json({ error: "Restart the engine on the computer that runs claude-manager", code: "local-only" }, { status: FORBIDDEN });
  if (callerOfRequest(req)?.agent) return Response.json({ error: "An agent may not restart the engine. Ask the owner to use Restart engine in the app" }, { status: FORBIDDEN });
  return null;
}

/** Starts a restart unless one is running (never two hosts at once) and returns the status to answer with. Chats keep running. */
export function beginRestart(deps = restartDeps): RestartStatus {
  if (current.state === "restarting") return current;
  const at = new Date().toISOString();
  current = { state: "restarting", at };
  deps.restart().then(
    ({ pid, report }) => { current = { state: "done", at, pid, ...(report ? { report, line: restartLine(report) } : {}) }; },
    (err: unknown) => {
      const error = err instanceof Error ? err.message : String(err);
      current = { state: "failed", at, error };
      console.error(`dashboard: engine restart failed: ${error}`);
    },
  );
  return current;
}

/** How long a message send that hit a host restart waits for the new host before its one resend. */
export const RESTART_SEND_WAIT_MS = 15_000;
/** How often that wait pings the host. */
const SEND_PING_EVERY_MS = 250;
const SEND_PING_TIMEOUT_MS = 1000;

/** What `waitRestartedHost` needs; tests replace them. */
export const gapDeps = {
  restarting: restartingNow,
  ping: async () => (await pingHost({ timeoutMs: SEND_PING_TIMEOUT_MS })) !== null,
  sleep: (ms: number) => Bun.sleep(ms),
  now: Date.now,
};

/**
 * A request that found no host while a restart is in flight: waits up to RESTART_SEND_WAIT_MS for the new host to answer
 * ping. True when it did (the caller may send once more); false when no restart is in flight or no host came back.
 */
export async function waitRestartedHost(d = gapDeps): Promise<boolean> {
  if (!d.restarting()) return false;
  for (const end = d.now() + RESTART_SEND_WAIT_MS; d.now() < end; await d.sleep(SEND_PING_EVERY_MS)) {
    if (await d.ping()) return true;
  }
  return false;
}
