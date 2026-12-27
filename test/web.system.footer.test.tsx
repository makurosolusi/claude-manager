import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import { Sidebar } from "../src/web/components/shell.sidebar.tsx";
import { systemActions } from "../src/web/components/shell.system.details.tsx";
import { dashboardShellsText, LastRestart, RESTART_BURST_MS, RESTART_POLL_MS, RESTART_VIEW_FAST_MS, RESTART_VIEW_POLL_MS, restartViewDelay, RESTART_WAIT_MS, restartNote, runSystemAction, UpdateReady } from "../src/web/components/shell.system.tsx";
import type { RestartStatus, RestartView } from "../src/server/host.restart.api.ts";
import type { RestartReport } from "../src/host/host.handoff.types.ts";
import { ThemeToggle } from "../src/web/components/theme.toggle.tsx";
import { SYNC_IDLE_STALL_MS, SYNC_INGEST_STUCK_MS, SYNC_STEP_STUCK_MS, syncExplain, syncState, syncSummary, systemStatus } from "../src/web/lib/system.status.ts";
import { closeManagersSocket, getInbox } from "../src/web/lib/use.managers.ts";

// The sidebar footer's System card: engine + sync status, its popover actions, the rail, and the theme button.

const NOW = Date.parse("2026-12-06T10:00:00Z"); // test-only clock
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const meta = (o: Partial<SyncMeta> = {}): SyncMeta => ({ synced_at: ago(2_000), changed_at: null, error: null, warnings: [], interval_ms: 5_000, ...o });

describe("sync state", () => {
  test("a late sync with a step still running is catching up, not stalled; a stuck step or no step is stalled", () => {
    expect(syncState(meta(), NOW)).toBe("ok");
    expect(syncState(meta({ synced_at: ago(20_000), busy: { step: "engine", since: ago(8_000) } }), NOW)).toBe("syncing");
    expect(syncState(meta({ synced_at: ago(90_000), busy: { step: "engine", since: ago(SYNC_STEP_STUCK_MS + 1) } }), NOW)).toBe("stalled");
    expect(syncState(meta({ synced_at: ago(20_000) }), NOW)).toBe("ok"); // nothing running, under a minute: not a stall yet
    expect(syncState(meta({ synced_at: ago(SYNC_IDLE_STALL_MS + 1) }), NOW)).toBe("stalled");
  });

  test("ingest may run up to five minutes (a first run) before it counts as stuck", () => {
    const ingest = (ms: number) => meta({ synced_at: ago(ms + 1_000), busy: { step: "ingest", since: ago(ms) } });
    expect(syncState(ingest(4 * 60_000), NOW)).toBe("syncing");
    expect(syncState(ingest(SYNC_INGEST_STUCK_MS + 1), NOW)).toBe("stalled");
  });

  test("ages come from the server plus time since receipt, so a skewed client clock changes nothing", () => {
    // The server says 10 s since the last sync; the client clock is an hour ahead of the server's timestamps.
    const skewed = meta({ synced_at: ago(3_600_000), synced_age_ms: 10_000, received_at: NOW - 2_000 });
    expect(syncState(skewed, NOW)).toBe("ok");
    expect(syncSummary(skewed, NOW)).toBe("Synced 12s ago");
    const stuck = meta({ synced_at: ago(0), synced_age_ms: 90_000, busy: { step: "engine", since: ago(0), age_ms: 70_000 }, received_at: NOW });
    expect(syncState(stuck, NOW)).toBe("stalled");
  });

  test("a silent server is not a stall: the verdict takes the ages it reported, the age shown goes on counting", () => {
    const got = (o: Partial<SyncMeta>, before: number) => meta({ synced_at: ago(before), received_at: NOW - before, ...o });
    const silent = got({ synced_age_ms: 5_000 }, 90_000);
    expect(syncState(silent, NOW)).toBe("ok");
    expect(syncSummary(silent, NOW)).toBe("Synced 1m ago");
    expect(syncState(got({ synced_age_ms: 120_000 }, 0), NOW)).toBe("stalled");
    const busy = (age_ms: number) => got({ synced_age_ms: 20_000, busy: { step: "engine", since: ago(0), age_ms } }, 5 * 60_000);
    expect(syncState(busy(10_000), NOW)).toBe("syncing");
    expect(syncState(busy(SYNC_STEP_STUCK_MS + 1), NOW)).toBe("stalled");
    expect(syncState(got({ synced_at: ago(2 * 60_000) }, 0), NOW)).toBe("stalled"); // an older server sends no ages
  });

  test("stalled is explained in plain words with the step that holds it up", () => {
    const stuck = meta({ synced_at: ago(90_000), busy: { step: "engine", since: ago(75_000) } });
    expect(syncSummary(stuck, NOW)).toBe("Sync stalled · 1m");
    expect(syncExplain(stuck, NOW)).toContain("Stuck checking the managers engine for 1m");
    expect(syncExplain(stuck, NOW)).toContain("restarting the engine");
    expect(syncExplain(meta({ synced_at: ago(SYNC_IDLE_STALL_MS + 5_000) }), NOW)).toContain("none is running");
    expect(syncExplain(meta({ error: "disk full" }), NOW)).toContain("The last sync failed: disk full");
    expect(syncSummary(meta(), NOW)).toBe("Synced 2s ago");
  });
});

describe("system status", () => {
  test("maps engine and sync to Running, Starting, Stopped, Degraded; only Running pulses", () => {
    expect(systemStatus("up", "ok")).toMatchObject({ key: "running", label: "Running", tone: "success", live: true });
    expect(systemStatus("up", "syncing").key).toBe("running");
    expect(systemStatus("checking", "ok")).toMatchObject({ key: "starting", live: false });
    expect(systemStatus("up", "connecting").key).toBe("starting");
    expect(systemStatus("stopped", "ok")).toMatchObject({ key: "stopped", tone: "neutral" });
    expect(systemStatus("down", "ok")).toMatchObject({ key: "stopped", tone: "warning" });
    expect(systemStatus("up", "stalled")).toMatchObject({ key: "degraded", tone: "warning" });
    expect(systemStatus("up", "ok", true).key).toBe("degraded");
    expect(systemStatus("error", "ok").key).toBe("degraded");
    expect(systemStatus("up", "failed")).toMatchObject({ key: "degraded", tone: "danger" });
  });
});

describe("popover actions", () => {
  test("a stopped engine offers Start, a running one Restart (confirmed); a bad sync offers Retry; Logs and Machine are links", () => {
    expect(systemActions("down", "ok")[0]).toMatchObject({ id: "start", run: "startHost" });
    expect(systemActions("stopped", "ok")[0]).toMatchObject({ id: "start", run: "startHost" });
    expect(systemActions("up", "ok")[0]).toMatchObject({ id: "restart", run: "restartHost", confirm: true });
    expect(systemActions("up", "stalled")[1]).toMatchObject({ label: "Retry sync check", run: "refreshMeta" });
    expect(systemActions("up", "ok").slice(2).map((a) => a.href)).toEqual(["#/logs", "#/machine"]);
  });

  // test-only fakes of the client calls; a restart answers "restarting" and is then polled.
  const LIVE = { hostRestarting: false, openShells: 0, supervised: true, update: null };
  const report = (o: Partial<RestartReport> = {}): RestartReport => ({ ms: 2400, reattached: 5, resumed: 1, cut: 0, workLost: 0, ...o });
  const fakes = (states: RestartStatus["state"][], error?: string, done: Partial<RestartStatus> = {}) => {
    const calls: string[] = [];
    const fake = {
      startHost: async () => void calls.push("start"),
      restartHost: async (): Promise<RestartStatus> => (calls.push("restart"), { state: "restarting", at: null }),
      getRestartStatus: async (): Promise<RestartView> => {
        calls.push("status");
        const state = states.shift() ?? "restarting";
        return { state, at: null, ...LIVE, ...(error ? { error } : {}), ...(state === "done" ? done : {}) };
      },
      refreshMeta: () => void calls.push("meta"),
      sleep: async () => {},
    };
    return { calls, fake };
  };

  test("each action calls its API; Restart polls the status until the engine is back and shows its report", async () => {
    const line = "Restarted in 2.4 s · 5 kept running · 1 resumed · work lost 0";
    const { calls, fake } = fakes(["restarting", "done"], undefined, { report: report(), line });
    for (const a of systemActions("down", "ok").slice(0, 2)) await runSystemAction(a, fake);
    expect(await runSystemAction(systemActions("up", "ok")[0]!, fake)).toEqual({ tone: "success", text: line });
    expect(calls).toEqual(["start", "meta", "restart", "status", "status"]);
  });

  test("work lost above 0 is a warning with the plain number; a started host (no report) says so", () => {
    const line = "Restarted in 3.1 s · 4 kept running · 0 resumed · work lost 2";
    expect(restartNote({ state: "done", at: null, report: report({ workLost: 2 }), line })).toEqual({ tone: "warning", text: line });
    expect(restartNote({ state: "done", at: null, pid: 3 })).toEqual({ tone: "success", text: "Engine started" });
  });

  test("a failed restart throws its reason; one that never ends gives up with a pointer to Machine", async () => {
    const restart = systemActions("up", "ok")[0]!;
    await expect(runSystemAction(restart, fakes(["failed"], "host pid 4 is still stopping").fake)).rejects.toThrow("host pid 4 is still stopping");
    const { calls, fake } = fakes([]);
    await expect(runSystemAction(restart, fake)).rejects.toThrow("check it on Machine");
    expect(calls.filter((c) => c === "status").length).toBe(RESTART_WAIT_MS / RESTART_POLL_MS);
  });
});

describe("footer rendering", () => {
  // The managers socket reads `location`, the Workspace link reads `localStorage`: give the static render both when absent.
  const g = globalThis as { location?: unknown; localStorage?: unknown };
  // By value: an earlier file that put a global "back" may have left the name behind, holding undefined.
  const had = { location: g.location !== undefined, localStorage: g.localStorage !== undefined };
  beforeAll(() => {
    if (!had.location) g.location = { protocol: "http:", host: "127.0.0.1:5755", hostname: "127.0.0.1", port: "5755", hash: "" };
    if (!had.localStorage) g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  });
  // The inbox is a module-level singleton shared by every test file in one `bun test` process: an earlier file that loaded it
  // (web.poll.visible) flips the host from "checking" to "up", so the card would read Running. Put it back to its first-render
  // state; `getInbox()` returns the live object, so resetting it in place needs no product export.
  beforeEach(() => void Object.assign(getInbox(), { approvals: [], requests: [], error: null, loaded: false }));
  afterEach(closeManagersSocket);
  afterAll(() => {
    if (!had.location) delete g.location;
    if (!had.localStorage) delete g.localStorage;
  });
  // The footer reads the clock at render time (useNow → Date.now), so pin it to NOW for the same instant the data uses.
  const render = (rail: boolean) => {
    setSystemTime(new Date(NOW));
    try {
      return renderToStaticMarkup(createElement(Sidebar, { path: "/", range: "30d", rail, canToggle: true, onToggle: () => {}, meta: meta(), onSearch: () => {} }));
    } finally {
      setSystemTime(); // no argument: back to the real clock
    }
  };

  test("expanded: one System row with its summary, Settings with its shortcut, the theme button; no loose sync dot", () => {
    const html = render(false);
    expect(html).toContain('aria-label="System: Starting. Synced 2s ago. Show details"');
    expect(html).toContain(">Synced 2s ago<");
    expect(html).toMatch(/<kbd[^>]*>(⌘,|Ctrl\+,)<\/kbd>/);
    expect(html).toContain('aria-label="Theme: System theme. Activate for Light theme"');
    expect(html).not.toContain("Host running");
    expect(html).toMatch(/role="tooltip"[^>]*>Starting · Synced 2s ago</); // the full text, for a truncated row
  });

  test("collapsed: icons only, the engine icon in its state's tone, tooltips and the same popover", () => {
    const html = render(true);
    expect(html).toContain("lucide-server size-4 text-tone-info-fg");
    expect(html).toMatch(/role="tooltip"[^>]*>Starting · Synced 2s ago</);
    expect(html).toContain('aria-label="System status"');
    expect(html).not.toContain(">Synced 2s ago</span><svg");
    expect(html).toMatch(/role="tooltip"[^>]*>Settings \((⌘,|Ctrl\+,)\)</);
  });

  test("the card reads the restart view every 500 ms while a restart runs or for a burst after the feed re-syncs, else every 15 s", () => {
    expect(RESTART_VIEW_FAST_MS).toBe(500);
    expect(restartViewDelay(true, 0, NOW)).toBe(RESTART_VIEW_FAST_MS); // the marker: a restart from the terminal too
    expect(restartViewDelay(false, NOW + RESTART_BURST_MS, NOW)).toBe(RESTART_VIEW_FAST_MS); // just reconnected
    expect(restartViewDelay(false, NOW + RESTART_BURST_MS, NOW + RESTART_BURST_MS)).toBe(RESTART_VIEW_POLL_MS);
    expect(restartViewDelay(false, 0, NOW)).toBe(RESTART_VIEW_POLL_MS);
  });

  test("the last restart's line shows work lost plainly, in the warning colour above 0", () => {
    const ok = renderToStaticMarkup(createElement(LastRestart, { line: "Restarted in 2.4 s · work lost 0", lost: 0 }));
    expect(ok).toContain("work lost 0");
    expect(ok).toContain("text-muted-foreground");
    expect(renderToStaticMarkup(createElement(LastRestart, { line: "Restarted in 2.4 s · work lost 1", lost: 1 }))).toContain("text-tone-warning-fg");
  });

  test("a deferred dashboard update is a calm card with a Restart dashboard button; the confirm counts the terminals", () => {
    let clicked = 0;
    const html = renderToStaticMarkup(createElement(UpdateReady, { hostLine: "Restarted in 1.0 s · 2 kept running · 0 resumed · work lost 0", busy: false, onRestart: () => void clicked++ }));
    expect(html).toContain("Updates by itself when your terminals are done");
    expect(html).toContain("2 kept running");
    expect(html).toMatch(/<button[^>]*>Restart dashboard<\/button>/);
    expect(dashboardShellsText(1)).toBe("1 open terminal in the dashboard will close.");
    expect(dashboardShellsText(3)).toBe("3 open terminals in the dashboard will close.");
    expect(dashboardShellsText(0)).toBe("No terminals are open in the dashboard.");
  });

  test("the theme button cycles system, light, dark with a tooltip naming the next one", () => {
    expect(renderToStaticMarkup(createElement(ThemeToggle, { compact: true }))).toContain("System theme · click for light theme");
  });
});
