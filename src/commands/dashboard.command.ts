import { flushAutosaveMarks } from "../server/workspace.files.api.ts";
import type { Database } from "bun:sqlite";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { openDb } from "../db/db.schema.ts";
import { sync } from "../ingest/ingest.service.ts";
import { DEFAULT_DASHBOARD_PORT, handleRequest, SYNC_INTERVAL_MS, type MetaProvider } from "../server/dashboard.api.ts";
import { setPrivacy } from "../server/privacy.state.ts";
import { liveMeta } from "../server/dashboard.meta.ts";
import type { SyncMeta } from "../server/dashboard.types.ts";
import { createSessionToken, type WriteSession } from "../server/write.guard.ts";
import { managersSettings } from "../config/config.managers.ts";
import { allowlists, type Access } from "../server/access.guard.ts";
import { appShell } from "../server/app.shell.ts";
import { cancelLogin } from "../claude/claude.auth.login.ts";
import { gatedFetch, serveDashboard, startupLines } from "../server/dashboard.serve.ts";
import { MANAGERS_WS_PATH } from "../server/managers.api.ts";
import { NODES_IDLE_S, NODES_PATH } from "../server/nodes.api.ts";
import { FEEDBACK_IDLE_S, FEEDBACK_PATH } from "../server/feedback.api.ts";
import { CLAUDE_API_IDLE_S, CLAUDE_LONG_PATHS } from "../server/claude.version.api.ts";
import { REMOTES_EVENTS_PATH, REMOTES_PATH } from "../server/remotes.api.ts";
import { extendQuitIdle } from "../server/apps.api.ts";
import { extendTelegramIdle } from "../server/telegram.api.guard.ts";
import { UNDO_PATH } from "../server/workspace.changes.api.ts";
import { rootById } from "../server/workspace.api.ts";
import { stopAll as stopPreviews } from "../server/workspace.preview.ts";
import { stopAll as stopShells } from "../server/workspace.shells.ts";
import { createManagersHub, type ManagersHub } from "../server/managers.ws.ts";
import { createLiveSocket, SPEECH_LIVE_PATH } from "../server/speech.live.ts";
import { appPage } from "../server/app.assets.ts";
import type { Command } from "./command.types.ts";
import { registerDashboard, unregisterDashboard } from "../server/dashboard.registry.ts";
import { stopDesktopJobs } from "../server/desktop.api.ts";
import { desktop } from "../server/desktop.broker.ts";
import { startMessagesWatch } from "../server/messages.watch.ts";
import { startKeys } from "../server/keys.child.ts";
import { createLinks } from "../server/voice.outside.links.ts";
import { atOnce } from "../server/at.once.wire.ts";
import { stopQuick } from "../server/quick.api.ts";
import { startChatSearch } from "../search/search.service.ts";
import { startMemory } from "../memory/memory.service.ts";
import { startOrphansLoop } from "./dashboard.orphans.tick.ts";
import { startTrashPurgeLoop } from "./dashboard.trash.tick.ts";
import { startUpdateLoop } from "./dashboard.update.tick.ts";
import { startCrashGuard } from "./dashboard.crash.ts";
import { recordSync, startSyncLoop } from "./dashboard.sync.tick.ts";
import { formatSync } from "./sync.command.ts";
import { loadAfreshOnce, rotateServiceLog } from "../service/service.manager.ts";
import { isSupervised, RESTART_EXIT_CODE } from "../service/service.units.ts";
import { revertOnStartFailure, watchPending } from "../server/dashboard.bind.revert.ts";

import { installProblemLog } from "../work/work.problems.ts";

export { finalizeSleepTick, recordSync, syncTick } from "./dashboard.sync.tick.ts";

const MAX_PORT = 65535;
const UNDO_IDLE_S = 90; // the host waits up to 60 s for an undo, plus a margin
/** launchd ends this process within that time; still here means the reload did not happen, so start as we are. */
const RELOAD_WAIT_MS = 10_000;

function parsePort(raw: string): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < 1 || n > MAX_PORT) throw new CliError(`invalid --port "${raw}": use 1-${MAX_PORT}`);
  return n;
}

/** What the start reads from the config; throws for one that can't be used. */
async function startSettings(rawPort: string | undefined) {
  const config = await loadConfig();
  return { config, port: rawPort ? parsePort(rawPort) : (config.dashboardPort ?? DEFAULT_DASHBOARD_PORT), settings: managersSettings(config).settings };
}

function serve(db: Database, port: number, meta: MetaProvider, session: WriteSession & { access: Access }, hub: ManagersHub) {
  const live = createLiveSocket(session, port);
  const inner = (req: Request, server: Parameters<ManagersHub["upgrade"]>[1]) => {
    const path = new URL(req.url).pathname;
    if (path === MANAGERS_WS_PATH) return hub.upgrade(req, server);
    if (path === SPEECH_LIVE_PATH) return live.upgrade(req, server);
    if (path === UNDO_PATH) server.timeout(req, UNDO_IDLE_S); // Bun closes a quiet connection after 10 s; an Undo on a big tree outlasts that
    if (path === REMOTES_EVENTS_PATH) server.timeout(req, 0); // a push stream that stays open as long as the page does
    else if (path.startsWith(REMOTES_PATH)) server.timeout(req, NODES_IDLE_S); // an add runs the same ssh calls as a node add
    if (path.startsWith(NODES_PATH)) server.timeout(req, NODES_IDLE_S); // an add runs two ssh calls (up to 75 s)
    if (path.startsWith(FEEDBACK_PATH)) server.timeout(req, FEEDBACK_IDLE_S); // Apply runs ssh calls to every remote, Test waits on the server
    if (CLAUDE_LONG_PATHS.has(path)) server.timeout(req, CLAUDE_API_IDLE_S); // Update and Re-check wait on the updater and version reads
    extendQuitIdle(path, req, server); // a quit waits 10 s for the app to go
    extendTelegramIdle(path, req, server); // token and pairing calls wait on Telegram past Bun's 10 s cut
    return handleRequest(req, db, port, meta, session) ?? new Response("Not Found", { status: 404 });
  };
  return serveDashboard({ hostname: session.access.bind, port, routes: appShell(appPage, session.access), fetch: gatedFetch(inner, session.access), websocket: hub.websocket, live: live.websocket });
}

export const dashboardCommand: Command = {
  name: "dashboard",
  summary: "Open a local web dashboard of usage and estimated cost",
  usage: `Usage: claude-manager dashboard [--port <n>] [--host <addr>] [--read-only] [--privacy]

Syncs transcripts, then serves a dashboard at http://127.0.0.1:<port>
(default port ${DEFAULT_DASHBOARD_PORT}, or config "dashboardPort"). New transcript data is
picked up every ${SYNC_INTERVAL_MS / 1000}s. Costs are estimates at API list prices, not your bill.
Agents can be edited from the page; pass --read-only to disable all writes.
Stop with Ctrl+C.

Options:
  --port <n>     Port to listen on
  --host <addr>  Address to bind (default 127.0.0.1, or config "dashboardHost"); 0.0.0.0 or ::
                 for every interface. Other devices must pair: claude-manager devices pair
  --read-only    Disable every write (create, edit, delete, enable, disable, pairing)
  --privacy      Hide machine details (processes, ports, env warnings, outside agents, absolute paths) for
                 screenshots and screen sharing; or set config "dashboardPrivacy": true. Toggle it in the top bar`,
  async run(args) {
    const { values } = parseArgs({ args, options: { port: { type: "string" }, host: { type: "string" }, "read-only": { type: "boolean" }, privacy: { type: "boolean" } } });
    const readOnly = values["read-only"] ?? false;
    const crashGuard = startCrashGuard(readOnly);
    if (!readOnly && (await loadAfreshOnce())) await Bun.sleep(RELOAD_WAIT_MS); // before any port or database is opened
    const { config, port, settings } = await startSettings(values.port).catch(async (err: Error) => {
      await crashGuard.goBackIfCrashing({ bind: undefined, port: DEFAULT_DASHBOARD_PORT }); // no address can be read
      throw err;
    });
    setPrivacy(values.privacy === true || config.dashboardPrivacy === true);
    const bind = values.host?.trim() || settings.dashboardHost;
    const state: SyncMeta = { synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: SYNC_INTERVAL_MS };
    const meta = liveMeta(state);
    const session = { readOnly, token: readOnly ? null : createSessionToken(), access: allowlists(settings, bind, port) };

    if (isSupervised()) rotateServiceLog();
    await crashGuard.goBackIfCrashing({ bind, port });
    const db = openDb();
    installProblemLog("dashboard");
    const hub = createManagersHub(session, port, { resolveRoot: (id) => rootById(db, id) });
    console.log("Syncing transcripts (the first run can take a minute)…");
    const server = await sync(db)
      .then((r) => {
        recordSync(state, r);
        console.log(formatSync(r));
        return serve(db, port, meta, session, hub);
      })
      .catch(async (err: Error) => {
        // An "Apply now" change that can't start puts the old address back (never throws: dashboard.bind.revert.ts).
        const reverted = await revertOnStartFailure(db, err);
        crashGuard.startFailed(err, reverted);
        hub.stop();
        db.close();
        if (reverted && isSupervised()) return null; // the supervisor starts it again on the old values
        throw err;
      });
    if (!server) return RESTART_EXIT_CODE;
    const unwatch = watchPending(db);
    const timer = startSyncLoop(db, state, readOnly);
    const stopSearch = startChatSearch(readOnly);
    const stopMemory = startMemory(db, readOnly);
    const reaper = startOrphansLoop(state, readOnly);
    const purger = startTrashPurgeLoop(readOnly);
    const stopAutoUpdate = startUpdateLoop(readOnly, isSupervised(), bind, server.port ?? port);
    if (!readOnly) desktop.start();
    const stopMessages = !readOnly && process.platform === "darwin" ? startMessagesWatch() : null;
    const keys = readOnly ? null : startKeys(createLinks({ own: hub.outside }));
    registerDashboard(server.port ?? port);
    process.once("exit", () => unregisterDashboard());
    for (const line of startupLines(bind, server.port ?? port)) console.log(line);
    await new Promise<void>((resolve) =>
      process.once("SIGINT", () => {
        unwatch();
        stopSearch();
        stopMemory();
        clearInterval(timer);
        if (reaper) clearInterval(reaper);
        if (purger) clearInterval(purger);
        stopAutoUpdate?.();
        unregisterDashboard();
        keys?.stop();
        stopMessages?.();
        hub.stop();
        stopPreviews();
        void stopShells().catch((err: Error) => console.warn(`dashboard: stop web shells: ${err.message}`));
        atOnce.stop();
        void stopQuick().catch((err: Error) => console.warn(`dashboard: stop voice orders: ${err.message}`));
        void stopDesktopJobs().catch((err: Error) => console.warn(`dashboard: stop desktop jobs: ${err.message}`));
        cancelLogin(); // the detached `claude auth login` child would outlive the dashboard
        server.stop(true);
        db.close();
        void flushAutosaveMarks().finally(resolve);
      }),
    );
    return 0;
  },
};
