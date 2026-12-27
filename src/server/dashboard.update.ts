import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import { ensureHostDir, hostDir } from "../host/host.paths.ts";
import { restartServiceIfInstalled } from "../service/service.manager.ts";

// Install's deferred dashboard restart (manager decision 2): with workspace terminals open in the dashboard, install
// restarts the host (lossless) but leaves the dashboard service running, and writes this marker. The dashboard restarts
// itself when nothing is in use (commands/dashboard.update.tick.ts); a marker older than the dashboard process is already
// served and means nothing.

/** What install left for the dashboard: when, and its host restart line. */
export interface DashboardUpdate { at: string; hostLine: string | null }

const updatePath = () => join(hostDir(), "dashboard-update.json");

/** Records that install skipped the dashboard restart (0600). */
export function markDashboardUpdate(hostLine: string | null, now = new Date()): void {
  ensureHostDir();
  writeFileSync(updatePath(), JSON.stringify({ at: now.toISOString(), hostLine } satisfies DashboardUpdate), { mode: 0o600 });
}

/** The pending update when install wrote it after `startedAt` (this dashboard's start), else null. */
export function pendingDashboardUpdate(startedAt = performance.timeOrigin): DashboardUpdate | null {
  let text: string;
  try {
    text = readFileSync(updatePath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`reading the dashboard update marker ${updatePath()} failed: ${(err as Error).message}`, { cause: err });
  }
  const u = JSON.parse(text) as DashboardUpdate;
  return Date.parse(u.at) > startedAt ? u : null;
}

export const clearDashboardUpdate = (): void => rmSync(updatePath(), { force: true });

/** What the dashboard step of install needs; tests pass fakes. */
export interface DashboardRestartDeps {
  /** Workspace terminals running in the live dashboard (0 when none answers, null when it can't say). */
  openShells: () => Promise<number | null>;
  /** Restarts an installed dashboard service; false when none is installed. */
  restart: () => Promise<boolean>;
  mark: (hostLine: string | null) => void;
}

/**
 * Open terminals from a dashboard's restart view: 0 when it runs outside the service (install never restarts it); null
 * when it predates the count (the first upgrade): unknown, so its terminals are kept rather than cut.
 */
export function openShellsOf(status: number, body: unknown): number | null {
  const view = body as { supervised?: unknown; openShells?: unknown } | null;
  if (status !== 200 || typeof view?.supervised !== "boolean" || typeof view.openShells !== "number") return null;
  return view.supervised ? view.openShells : 0;
}

/** Workspace terminals open in the running service dashboard (`openShellsOf`); 0 when no dashboard runs or answers (nothing to keep). */
export async function liveOpenShells(): Promise<number | null> {
  // Loaded here: control.call reaches the whole route table, which imports this module.
  const { liveApi } = await import("../control/control.call.ts");
  try {
    const { status, body } = await liveApi()("GET", "/api/managers/host/restart");
    return openShellsOf(status, body);
  } catch (err) {
    if (err instanceof CliError) return 0; // no dashboard running, or it did not answer: no terminal to keep
    throw new Error(`asking the dashboard for its open terminals failed: ${(err as Error).message}`, { cause: err });
  }
}

const REAL: DashboardRestartDeps = { openShells: liveOpenShells, restart: () => restartServiceIfInstalled(), mark: markDashboardUpdate };

/**
 * Install's dashboard step: restart the dashboard service at once, unless the owner has terminals open in it (a restart
 * would close them). Then it marks the update as ready and the dashboard restarts itself when they are done.
 * A service that won't start is said in one line and not claimed as restarted; the install itself is done.
 */
export async function restartDashboardOrDefer(hostLine: string | null, d: DashboardRestartDeps = REAL): Promise<{ serviceRestarted: boolean; openShells: number | null }> {
  const openShells = await d.openShells();
  if (openShells === null || openShells > 0) {
    d.mark(hostLine);
    return { serviceRestarted: false, openShells };
  }
  clearDashboardUpdate();
  try {
    return { serviceRestarted: await d.restart(), openShells: 0 };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    console.error(err.message);
    return { serviceRestarted: false, openShells: 0 };
  }
}
