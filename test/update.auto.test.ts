import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateTick, type UpdateTickDeps } from "../src/commands/dashboard.update.tick.ts";
import { type AutoFacts, type AutoMarker, decideAutoUpdate, emptyMarker, readMarker, SOAK_MS, writeMarker } from "../src/update/update.auto.ts";
import { fetchLatestRelease } from "../src/update/update.service.ts";

const NOW = Date.UTC(2026, 11, 20);
const facts = (p: Partial<AutoFacts> = {}): AutoFacts => ({
  enabled: true, supervised: true, installable: true, current: "3.28.1", latestTag: "v3.29.0", publishedAt: NOW - SOAK_MS - 1, now: NOW,
  failed: [], busyChats: 0, openTerminals: 0, ...p,
});
const why = (p: Partial<AutoFacts>) => decideAutoUpdate(facts(p));

describe("decideAutoUpdate", () => {
  test("installs a newer, soaked release when everything is safe", () => {
    expect(why({})).toEqual({ act: "install", version: "3.29.0" });
  });
  test("each unsafe fact waits with its own reason", () => {
    expect(why({ enabled: false })).toEqual({ act: "wait", why: "off" });
    expect(why({ supervised: false })).toEqual({ act: "wait", why: "not-supervised" });
    expect(why({ installable: false })).toEqual({ act: "wait", why: "not-installable" });
    expect(why({ latestTag: null })).toEqual({ act: "wait", why: "check-failed" });
    expect(why({ publishedAt: NOW - 60_000 })).toEqual({ act: "wait", why: "soak" });
    expect(why({ publishedAt: null })).toEqual({ act: "wait", why: "soak" });
    expect(why({ failed: ["3.29.0"] })).toEqual({ act: "wait", why: "failed-before" });
    expect(why({ busyChats: 2 })).toEqual({ act: "wait", why: "busy" });
    expect(why({ openTerminals: 1 })).toEqual({ act: "wait", why: "terminals" });
  });
  test("never reinstalls or downgrades", () => {
    expect(why({ latestTag: "v3.28.1" })).toEqual({ act: "wait", why: "up-to-date" });
    expect(why({ latestTag: "v3.27.9" })).toEqual({ act: "wait", why: "up-to-date" });
    expect(why({ latestTag: "v2.99.99" })).toEqual({ act: "wait", why: "up-to-date" });
    expect(why({ latestTag: "v3.29.0-rc1" })).toEqual({ act: "wait", why: "up-to-date" });
  });
  test("a dev or source build is never replaced", () => {
    expect(why({ current: "3.28.1-dev" })).toEqual({ act: "wait", why: "not-installable" });
    expect(why({ current: "0.0.0-dev+abc" })).toEqual({ act: "wait", why: "not-installable" });
  });
});

describe("fetchLatestRelease published_at", () => {
  test("is read from the API answer", async () => {
    const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ tag_name: "v1.2.3", published_at: "2026-12-01T00:00:00Z" }) });
    process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // test-only: allows the loopback fake
    try {
      const base = `http://127.0.0.1:${srv.port}`;
      expect((await fetchLatestRelease({ repo: "o/r", api: base, download: base })).publishedAt).toBe(Date.UTC(2026, 11, 1));
    } finally {
      srv.stop(true);
    }
  });
});

describe("updateTick", () => {
  function setup(over: Partial<UpdateTickDeps> = {}) {
    let marker: AutoMarker = emptyMarker();
    let clock = NOW;
    const logs: string[] = [];
    const started: number[] = [];
    const prepared: string[] = [];
    const deps: UpdateTickDeps = {
      prepare: async (tag) => { prepared.push(tag); },
      installed: async () => null,
      enabled: async () => true, supervised: true, installable: async () => true,
      latest: async () => ({ tag: "v3.29.0", body: "", sizes: {}, publishedAt: NOW - SOAK_MS - 1 }),
      busyChats: async () => 0, openTerminals: () => 0,
      start: async () => (started.push(1), 4242),
      readMarker: () => marker, writeMarker: (m) => { marker = m; },
      now: () => clock, log: (l) => logs.push(l), current: "3.28.1", ...over,
    };
    return { deps, started, prepared, logs, marker: () => marker, advance: (ms: number) => { clock += ms; } };
  }

  test("writes the marker with the helper's pid and starts one run", async () => {
    const t = setup();
    expect(await updateTick(t.deps)).toEqual({ act: "install", version: "3.29.0" });
    expect(t.started).toHaveLength(1);
    expect(t.marker()).toMatchObject({ version: "3.29.0", pid: 4242, announced: false });
  });
  test("does not start when a terminal is open and remembers since when it waits", async () => {
    const t = setup({ openTerminals: () => 1 });
    expect(await updateTick(t.deps)).toEqual({ act: "wait", why: "terminals" });
    expect(t.started).toHaveLength(0);
    expect(t.marker()).toMatchObject({ waitingSince: NOW, waitingVersion: "3.29.0" });
    t.advance(60_000);
    await updateTick(t.deps);
    expect(t.marker().waitingSince).toBe(NOW);
  });
  test("a failed release is not tried again, and a dev build is left alone", async () => {
    const failed = setup();
    failed.deps.writeMarker({ ...emptyMarker(), failed: ["3.29.0"] });
    expect(await updateTick(failed.deps)).toEqual({ act: "wait", why: "failed-before" });
    const dev = setup({ current: "3.28.1-dev" });
    expect(await updateTick(dev.deps)).toEqual({ act: "wait", why: "not-installable" });
    expect(failed.started.length + dev.started.length).toBe(0);
  });
  test("off or unsupervised never even checks GitHub", async () => {
    let calls = 0;
    const latest = async () => (calls++, { tag: "v9.9.9", body: "", sizes: {} });
    expect(await updateTick(setup({ enabled: async () => false, latest }).deps)).toEqual({ act: "wait", why: "off" });
    expect(await updateTick(setup({ supervised: false, latest }).deps)).toEqual({ act: "wait", why: "not-supervised" });
    expect(calls).toBe(0);
  });
  test("downloads ahead while the install waits, the 24 h included, and at every tick until it goes", async () => {
    const soak = setup({ latest: async () => ({ tag: "v3.29.0", body: "", sizes: {}, publishedAt: NOW - 60_000 }) });
    expect(await updateTick(soak.deps)).toEqual({ act: "wait", why: "soak" });
    await updateTick(soak.deps);
    expect(soak.prepared).toEqual(["v3.29.0", "v3.29.0"]);
    expect(soak.started).toHaveLength(0);
    const busy = setup({ busyChats: async () => 1 });
    await updateTick(busy.deps);
    expect(busy.prepared).toEqual(["v3.29.0"]);
  });
  test("downloads nothing ahead when off, not newer, not installable, or installing right now", async () => {
    for (const t of [setup({ enabled: async () => false }), setup({ current: "3.29.0" }), setup({ installable: async () => false }), setup()]) {
      await updateTick(t.deps);
      expect(t.prepared).toEqual([]);
    }
  });
  test("a release already on disk and waiting for a restart is not downloaded ahead; a newer one is", async () => {
    const same = setup({ openTerminals: () => 1, installed: async () => "3.29.0" });
    await updateTick(same.deps);
    expect(same.prepared).toEqual([]);
    const older = setup({ openTerminals: () => 1, installed: async () => "3.28.2" });
    await updateTick(older.deps);
    expect(older.prepared).toEqual(["v3.29.0"]);
  });
  test("a failing release check or busy lookup starts nothing and does not throw", async () => {
    const a = setup({ latest: async () => { throw new Error("offline"); } });
    expect(await updateTick(a.deps)).toEqual({ act: "wait", why: "check-failed" });
    const b = setup({ busyChats: async () => { throw new Error("host answered badly"); } });
    expect(await updateTick(b.deps)).toBeNull();
    expect(b.started).toHaveLength(0);
    expect(b.logs.join("\n")).toContain("host answered badly");
  });
});

describe("marker file", () => {
  test("round-trips with mode 0600; a missing file reads as empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "auto-marker-"));
    try {
      const path = join(dir, "run", "auto-update.json");
      expect(readMarker(path)).toMatchObject({ version: "", pid: 0 });
      writeMarker({ ...emptyMarker(), version: "3.29.0", pid: 7, failed: ["3.28.0"] }, path);
      expect(readMarker(path)).toMatchObject({ version: "3.29.0", pid: 7, failed: ["3.28.0"] });
      if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
