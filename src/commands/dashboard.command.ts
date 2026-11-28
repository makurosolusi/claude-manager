import type { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { openDb } from "../db/db.schema.ts";
import { sync, type SyncResult } from "../ingest/ingest.service.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { canApplyHook } from "../policy/policy.hook.ts";
import { finalizeExpiredSleep } from "../policy/policy.service.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { DEFAULT_DASHBOARD_PORT, handleRequest, SYNC_INTERVAL_MS, type MetaProvider } from "../server/dashboard.api.ts";
import { liveMeta } from "../server/dashboard.meta.ts";
import type { SyncMeta } from "../server/dashboard.types.ts";
import { createSessionToken, type WriteSession } from "../server/write.guard.ts";
import { managersSettings } from "../config/config.managers.ts";
import { allowlists, type Access } from "../server/access.guard.ts";
import { gatedFetch, serveDashboard, startupLines } from "../server/dashboard.serve.ts";
import index from "../web/index.html";
import type { Command } from "./command.types.ts";
import { finalizeTemporaryTick } from "./dashboard.policy.tick.ts";
import { formatSync } from "./sync.command.ts";

const MAX_PORT = 65535;

function parsePort(raw: string): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > MAX_PORT) throw new CliError(`invalid --port "${raw}": use 1-${MAX_PORT}`);
  return n;
}

function serve(db: Database, port: number, meta: MetaProvider, session: WriteSession & { access: Access }) {
  const inner = (req: Request) => handleRequest(req, db, port, meta, session) ?? new Response("Not Found", { status: 404 });
  return serveDashboard({ hostname: session.access.bind, port, routes: { "/": index }, fetch: gatedFetch(inner, session.access) });
}

/** Records a sync outcome in `state` for /api/meta. */
export function recordSync(state: SyncMeta, r: SyncResult) {
  state.synced_at = new Date().toISOString();
  // New policy audit rows count as a change too, so the audit table and the policy-backed surfaces refetch.
  if (r.newRequests > 0 || r.changed > 0 || (r.policyAudit?.added ?? 0) > 0) state.changed_at = state.synced_at;
  state.error = null;
  state.warnings = r.warnings;
}

/**
 * Ends a sleep whose `until` has passed (`how: "auto"`) through `applyPolicy`, which reverts the sleep footprint.
 * Skipped read-only (no writes) and on a source run without the dev opt-in (re-apply needs the hook). Never throws:
 * a failure comes back as a sync warning and the banner stays "expired".
 */
export async function finalizeSleepTick(readOnly: boolean, now: Date = new Date()): Promise<string | null> {
  if (readOnly || !canApplyHook()) return null;
  try {
    const sleep = (await loadConfig()).policy?.sleep;
    if (!sleep || Date.parse(sleep.until) > now.getTime()) return null;
    await applyPolicy((c) => finalizeExpiredSleep(c, now));
    console.log(`dashboard: sleep mode ended at ${clockOf(sleep.until)}; prompts restored`);
    return null;
  } catch (err) {
    return `finish sleep mode: ${(err as Error).message}`;
  }
}

/** One background tick: sync, then finish an expired sleep and revert expired temporary cells. The later steps runs even when the sync throws. `syncFn` is injectable for tests. */
export async function syncTick(db: Database, state: SyncMeta, readOnly: boolean, syncFn: typeof sync = sync): Promise<void> {
  try {
    recordSync(state, await syncFn(db));
  } catch (err) {
    // Keep serving the last good data; the next tick retries.
    state.error = (err as Error).message;
    console.error(`dashboard: background sync failed: ${state.error}`);
  }
  for (const warning of [await finalizeSleepTick(readOnly), await finalizeTemporaryTick(readOnly)]) {
    if (warning) state.warnings = [...state.warnings, warning];
  }
}

function startSyncLoop(db: Database, state: SyncMeta, readOnly: boolean) {
  let running = false;
  return setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await syncTick(db, state, readOnly);
    } finally {
      running = false;
    }
  }, SYNC_INTERVAL_MS);
}

export const dashboardCommand: Command = {
  name: "dashboard",
  summary: "Open a local web dashboard of usage and estimated cost",
  usage: `Usage: claude-manager dashboard [--port <n>] [--host <addr>] [--read-only]

Syncs transcripts, then serves a dashboard at http://127.0.0.1:<port>
(default port ${DEFAULT_DASHBOARD_PORT}, or config "dashboardPort"). New transcript data is
picked up every ${SYNC_INTERVAL_MS / 1000}s. Costs are estimates at API list prices, not your bill.
Agents can be edited from the page; pass --read-only to disable all writes.
Stop with Ctrl+C.

Options:
  --port <n>     Port to listen on
  --host <addr>  Address to bind (default 127.0.0.1, or config "dashboardHost"); 0.0.0.0 or ::
                 for every interface. Other devices must pair: claude-manager devices pair
  --read-only    Disable every write (create, edit, delete, enable, disable, pairing)`,
  async run(args) {
    const { values } = parseArgs({ args, options: { port: { type: "string" }, host: { type: "string" }, "read-only": { type: "boolean" } } });
    const config = await loadConfig();
    const port = values.port ? parsePort(values.port) : (config.dashboardPort ?? DEFAULT_DASHBOARD_PORT);
    const { settings } = managersSettings(config);
    const bind = values.host?.trim() || settings.dashboardHost;
    const state: SyncMeta = { synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: SYNC_INTERVAL_MS };
    const meta = liveMeta(state);
    const readOnly = values["read-only"] ?? false;
    const session = { readOnly, token: readOnly ? null : createSessionToken(), access: allowlists(settings, bind, port) };

    const db = openDb();
    const server = await sync(db)
      .then((r) => {
        recordSync(state, r);
        console.log(formatSync(r));
        return serve(db, port, meta, session);
      })
      .catch((err) => {
        db.close();
        throw err;
      });
    const timer = startSyncLoop(db, state, readOnly);
    for (const line of startupLines(bind, server.port ?? port)) console.log(line);
    await new Promise<void>((resolve) =>
      process.once("SIGINT", () => {
        clearInterval(timer);
        server.stop(true);
        db.close();
        resolve();
      }),
    );
    return 0;
  },
};
