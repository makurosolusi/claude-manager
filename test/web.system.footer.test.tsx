import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import { Sidebar } from "../src/web/components/shell.sidebar.tsx";
import { systemActions } from "../src/web/components/shell.system.details.tsx";
import { runSystemAction } from "../src/web/components/shell.system.tsx";
import { ThemeToggle } from "../src/web/components/theme.toggle.tsx";
import { SYNC_STEP_STUCK_MS, syncExplain, syncState, syncSummary, systemStatus } from "../src/web/lib/system.status.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// The sidebar footer's System card: engine + sync status, its popover actions, the rail, and the theme button.

const NOW = Date.parse("2026-12-06T10:00:00Z"); // test-only clock
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const meta = (o: Partial<SyncMeta> = {}): SyncMeta => ({ synced_at: ago(2_000), changed_at: null, error: null, warnings: [], interval_ms: 5_000, ...o });

describe("sync state", () => {
  test("a late sync with a step still running is catching up, not stalled; a stuck step or no step is stalled", () => {
    expect(syncState(meta(), NOW)).toBe("ok");
    expect(syncState(meta({ synced_at: ago(20_000), busy: { step: "engine", since: ago(8_000) } }), NOW)).toBe("syncing");
    expect(syncState(meta({ synced_at: ago(90_000), busy: { step: "engine", since: ago(SYNC_STEP_STUCK_MS + 1) } }), NOW)).toBe("stalled");
    expect(syncState(meta({ synced_at: ago(20_000) }), NOW)).toBe("stalled");
  });

  test("stalled is explained in plain words with the step that holds it up", () => {
    const stuck = meta({ synced_at: ago(90_000), busy: { step: "engine", since: ago(75_000) } });
    expect(syncSummary(stuck, NOW)).toBe("Sync stalled · 1m");
    expect(syncExplain(stuck, NOW)).toContain("Stuck checking the managers engine for 1m");
    expect(syncExplain(stuck, NOW)).toContain("restarting the engine");
    expect(syncExplain(meta({ synced_at: ago(20_000) }), NOW)).toContain("none is running");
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

  test("each action calls its API", async () => {
    const calls: string[] = [];
    const fake = { startHost: async () => void calls.push("start"), restartHost: async () => (calls.push("restart"), { pid: 1 }), refreshMeta: () => void calls.push("meta") };
    for (const a of systemActions("down", "ok").slice(0, 2)) await runSystemAction(a, fake);
    expect(await runSystemAction(systemActions("up", "ok")[0]!, fake)).toContain("Managers resume");
    expect(calls).toEqual(["start", "meta", "restart"]);
  });
});

describe("footer rendering", () => {
  // The managers socket reads `location`, the Workspace link reads `localStorage`: give the static render both when absent.
  const g = globalThis as { location?: unknown; localStorage?: unknown };
  const had = { location: "location" in g, localStorage: "localStorage" in g };
  beforeAll(() => {
    if (!had.location) g.location = { protocol: "http:", host: "127.0.0.1:5755", hostname: "127.0.0.1", port: "5755", hash: "" };
    if (!had.localStorage) g.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  });
  afterEach(closeManagersSocket);
  afterAll(() => {
    if (!had.location) delete g.location;
    if (!had.localStorage) delete g.localStorage;
  });
  const render = (rail: boolean) =>
    renderToStaticMarkup(createElement(Sidebar, { path: "/", range: "30d", rail, canToggle: true, onToggle: () => {}, meta: meta({ synced_at: new Date(Date.now() - 2_000).toISOString() }) }));

  test("expanded: one System row with its summary, Settings with its shortcut, the theme button; no loose sync dot", () => {
    const html = render(false);
    expect(html).toContain('aria-label="System: Starting. Synced 2s ago. Show details"');
    expect(html).toContain(">Synced 2s ago<");
    expect(html).toMatch(/<kbd[^>]*>(⌘,|Ctrl\+,)<\/kbd>/);
    expect(html).toContain('aria-label="Theme: System theme. Activate for Light theme"');
    expect(html).not.toContain("Host running");
  });

  test("collapsed: icons only, with the status dot, tooltips and the same popover", () => {
    const html = render(true);
    expect(html).toMatch(/role="tooltip"[^>]*>Starting · Synced 2s ago</);
    expect(html).toContain('aria-label="System status"');
    expect(html).not.toContain(">Synced 2s ago</span><svg");
    expect(html).toMatch(/role="tooltip"[^>]*>Settings \((⌘,|Ctrl\+,)\)</);
  });

  test("the theme button cycles system, light, dark with a tooltip naming the next one", () => {
    expect(renderToStaticMarkup(createElement(ThemeToggle, { compact: true }))).toContain("System theme · click for light theme");
  });
});
