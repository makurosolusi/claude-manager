import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { configPath } from "../src/config/config.store.ts";
import { alertBody, alertDelayMs, ALERT_TITLE, HOLD_ALERT_MS, holdAlertTick, offeredApps, type HoldAlertDeps } from "../src/host/apps.alert.ts";
import { clearHeld, HOLD_EPISODE_GAP_MS, heldFilePath, markAlerted, readHeld, type HeldMarker } from "../src/policy/worker.held.ts";
import { runningFilePath } from "../src/policy/worker.governor.ts";
import type { AppRow, AppsView } from "../src/server/machine.types.ts";
import { useTempHome } from "./test.home.ts";

// test-only: a fake scan and a recording alert; nothing is sent and no app is touched.
useTempHome();
const GB = 1024 ** 3;
const MIN = 60_000;
const T0 = 1_800_000_000_000;
const MID = "mgr-1";
const app = (over: Partial<AppRow> = {}): AppRow => ({ asn: "0x0-0x1", pid: 7, startedAt: "", bundleId: "com.example.x", name: "Xcode", memBytes: 2.1 * GB, freedBytes: 1.9 * GB, cpu: 0, procs: 3, idleMin: 180, protected: null, suggest: { score: 1, extraWorkers: 1, why: "" }, ...over });
const view = (over: Partial<AppsView> = {}): AppsView => ({ supported: true, apps: [app()], availableBytes: 2.3 * GB, cap: 1, ratio: 1, activitySince: null, metric: "footprint", scannedAt: "", ...over });

const put = (path: string, data: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(data)); };
const held = (over: Partial<HeldMarker> = {}) => put(heldFilePath(MID), { since: T0, last: T0 + 11 * MIN, availableBytes: 2.3 * GB, memoryBound: true, ...over });
const running = (n: number, at: number) => put(runningFilePath(MID), { running: Array.from({ length: n }, (_, i) => ({ id: `w${i}`, t: at })) });

function rig(over: Partial<HoldAlertDeps> = {}, now = T0 + 12 * MIN) {
  const sent: [string, string][] = [];
  const logs: string[] = [];
  let scans = 0;
  const deps: HoldAlertDeps = { ownerAlert: (t, b) => { sent.push([t, b]); return "queued"; }, scan: async () => { scans++; return view(); }, log: (l) => logs.push(l), now: () => now, managerIds: () => [MID], ...over };
  return { sent, logs, scans: () => scans, tick: () => holdAlertTick(deps) };
}

describe("holdAlertTick", () => {
  test("tells the owner once per episode, in plain words, with no button", async () => {
    held();
    running(1, T0 + 11 * MIN);
    const r = rig();
    await r.tick();
    await r.tick();
    expect(r.sent).toEqual([[ALERT_TITLE, "A worker has waited 12 min for memory (2.3 GB free). Closing Xcode (idle 3 h, ~1.9 GB) would allow 1 more. Close it from the dashboard on this computer: Machine › Apps using memory."]]);
    expect(readHeld(MID)?.alerted).toBe(T0 + 12 * MIN);
  });

  test("a new episode after a long quiet gap may alert again", async () => {
    held({ alerted: T0 + 10 * MIN });
    const later = T0 + 11 * MIN + HOLD_EPISODE_GAP_MS + MIN;
    held({ since: later - 11 * MIN, last: later - MIN }); // noteHold starts a fresh marker, which has no `alerted`
    running(1, later - MIN);
    const r = rig({}, later);
    await r.tick();
    expect(r.sent).toHaveLength(1);
  });

  test("no alert before the delay, none for a load hold (and the marker goes), none once fewer workers run than the cap", async () => {
    running(1, T0 + 5 * MIN);
    held({ last: T0 + 5 * MIN });
    const early = rig({}, T0 + HOLD_ALERT_MS - 1);
    await early.tick();
    expect(early.sent).toEqual([]);
    expect(early.scans()).toBe(0);

    held({ memoryBound: false });
    const load = rig();
    await load.tick();
    expect(load.sent).toEqual([]);
    expect(readHeld(MID)).toBeNull();

    held();
    running(0, T0);
    const done = rig({ scan: async () => view({ cap: 2 }) });
    await done.tick();
    expect(done.sent).toEqual([]);
    expect(readHeld(MID)).toBeNull();
  });

  test("a stale episode is dropped without scanning", async () => {
    held({ last: T0 });
    const r = rig({}, T0 + HOLD_EPISODE_GAP_MS + 1);
    await r.tick();
    expect(r.sent).toEqual([]);
    expect(r.scans()).toBe(0);
    expect(readHeld(MID)).toBeNull();
  });

  test("an unreadable scan or an unsupported system sends nothing and keeps the hold", async () => {
    held();
    running(1, T0 + 11 * MIN);
    for (const v of [view({ error: "no" }), view({ supported: false })]) {
      const r = rig({ scan: async () => v });
      await r.tick();
      expect(r.sent).toEqual([]);
    }
    expect(readHeld(MID)).not.toBeNull();
  });

  test("a refused push is retried next minute; a failure is logged, not thrown", async () => {
    held();
    running(1, T0 + 11 * MIN);
    const refused = rig({ ownerAlert: () => "refused" });
    await refused.tick();
    expect(readHeld(MID)?.alerted).toBeUndefined();
    const broken = rig({ scan: async () => { throw new Error("top failed"); } });
    await broken.tick();
    expect(broken.logs).toEqual([`memory hold alert for manager ${MID} failed: top failed`]);
  });

  test("the delay can be overridden", async () => {
    held({ since: T0 + 9 * MIN, last: T0 + 11 * MIN });
    running(1, T0 + 11 * MIN);
    const r = rig({ alertMs: () => 2 * MIN });
    await r.tick();
    expect(r.sent).toHaveLength(1);
  });
});

describe("settings and privacy", () => {
  const setMin = (v: unknown) => put(configPath(), { telegram: { memoryAlertMin: v } });
  test("memoryAlertMin counts only as a whole number from 1 to 15", () => {
    expect(alertDelayMs()).toBe(HOLD_ALERT_MS);
    for (const [v, ms] of [[5, 5 * MIN], [15, 15 * MIN], [16, HOLD_ALERT_MS], [60, HOLD_ALERT_MS], [0, HOLD_ALERT_MS], [2.5, HOLD_ALERT_MS], ["3", HOLD_ALERT_MS]] as const) {
      setMin(v);
      expect(alertDelayMs()).toBe(ms);
    }
  });

  test("in privacy mode the alert leaves out the app's name", async () => {
    held();
    running(1, T0 + 11 * MIN);
    const r = rig({ privacy: () => true });
    await r.tick();
    expect(r.sent[0]![1]).not.toContain("Xcode");
    expect(r.sent[0]![1]).toContain("Closing one idle app (idle 3 h, ~1.9 GB) would allow 1 more.");
    expect(alertBody(12, view(), true)).not.toContain("Xcode");
  });

  test("/apps is named only when this bot can close apps, and never in privacy mode", async () => {
    held();
    running(1, T0 + 11 * MIN);
    const r = rig({ telegramClose: () => true });
    await r.tick();
    expect(r.sent[0]![1]).toContain("Send /apps here to close it.");
    expect(alertBody(12, view())).not.toContain("/apps");
    expect(alertBody(12, view(), true, true)).not.toContain("/apps");
  });

  test("marking an episode alerted re-reads the marker: a newer hold is kept, a cleared one stays cleared", () => {
    held();
    const stale = readHeld(MID)!;
    put(heldFilePath(MID), { ...stale, last: T0 + 14 * MIN, availableBytes: 1 * GB });
    markAlerted(MID, T0 + 15 * MIN);
    expect(readHeld(MID)).toEqual({ ...stale, last: T0 + 14 * MIN, availableBytes: 1 * GB, alerted: T0 + 15 * MIN });
    clearHeld(MID);
    markAlerted(MID, T0 + 16 * MIN);
    expect(readHeld(MID)).toBeNull();
  });
});

describe("alertBody", () => {
  test("the app it names is one /apps offers, even behind three that free no room", () => {
    const dull = [1, 2, 3].map((n) => app({ pid: n, name: `Dull${n}`, suggest: { score: 9, extraWorkers: 0, why: "idle" } }));
    const many = view({ apps: [...dull, app()] });
    expect(offeredApps(many).map((a) => a.name)).toEqual(["Xcode", "Dull1", "Dull2"]);
    expect(alertBody(12, many)).toContain("Closing Xcode");
  });

  test("without a suggestion it says so and names no close button", () => {
    const body = alertBody(12, view({ apps: [app({ suggest: null })] }));
    expect(body).toBe("A worker has waited 12 min for memory (2.3 GB free). No idle app is safe to suggest closing. Free memory yourself, or wait for a worker to finish.");
  });
});
