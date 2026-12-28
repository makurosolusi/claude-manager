import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { markActor } from "../server/access.guard.ts";
import { DEFAULT_DASHBOARD_PORT, handleRequest } from "../server/dashboard.api.ts";
import { liveMeta } from "../server/dashboard.meta.ts";
import { listDashboards, type DashboardEntry } from "../server/dashboard.registry.ts";
import { createSessionToken, TOKEN_HEADER } from "../server/write.guard.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import type { Caller } from "./control.caller.ts";
import type { Api, ApiResult } from "./control.types.ts";

// The dashboard API called in this process: the same routes, guards, locks and side effects as the page, no server needed.

const LIVE_TIMEOUT_MS = 10_000;
const META = { synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: 0 };

async function result(res: Response): Promise<ApiResult> {
  const raw = await res.text();
  try {
    return { status: res.status, body: raw ? JSON.parse(raw) : null };
  } catch {
    return { status: res.status, body: raw }; // an HTML or text answer
  }
}

const headersFor = (port: number, token: string, etag?: string) => ({
  host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, [TOKEN_HEADER]: token, "content-type": "application/json", ...(etag === undefined ? {} : { "if-match": etag }),
});

/** An `Api` on this process's own route table; `by` is recorded where the page records the device, `caller` decides what it may loosen. */
export function localApi(db: Database, by: string, caller?: Caller): Api {
  const port = loadConfigSync().dashboardPort ?? DEFAULT_DASHBOARD_PORT;
  const token = createSessionToken();
  const meta = liveMeta(META);
  return async (method, path, body, etag) => {
    const req = new Request(`http://127.0.0.1:${port}${path}`, { method, headers: headersFor(port, token, etag), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    markActor(req, by, caller);
    const res = await handleRequest(req, db, port, meta, { readOnly: false, token });
    if (!res) throw new Error(`no API route for ${method} ${path}`);
    return result(res);
  };
}

/** The running dashboard: the one on the configured port, else the newest. */
export function runningDashboard(): DashboardEntry | null {
  const port = loadConfigSync().dashboardPort ?? DEFAULT_DASHBOARD_PORT;
  const live = listDashboards().filter((d) => pidAlive(d.pid)).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return live.find((d) => d.port === port) ?? live[0] ?? null;
}

/** An `Api` on the running dashboard over loopback, for state that lives in that process. */
export function liveApi(timeoutMs = LIVE_TIMEOUT_MS): Api {
  const entry = runningDashboard();
  if (!entry) throw new CliError("the dashboard is not running; start it with: claude-manager dashboard", 1, "conflict");
  const base = `http://127.0.0.1:${entry.port}`;
  return async (method, path, body, etag) => {
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      const { token } = (await (await fetch(`${base}/api/session`, { signal })).json()) as { token: string | null };
      return await result(await fetch(base + path, { method, signal, headers: headersFor(entry.port, token ?? "", etag), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    } catch (err) {
      throw new CliError(`the dashboard on port ${entry.port} did not answer (${(err as Error).message}); start it with: claude-manager dashboard`, 1, "conflict");
    }
  };
}
