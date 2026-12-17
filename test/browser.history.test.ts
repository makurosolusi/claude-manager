import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditBrowser } from "../src/browser/browser.audit.ts";
import { isNavigation, listHistory, purgeHistory, sessionTimeline, THUMB_QUALITY } from "../src/browser/browser.history.ts";
import { readLedger } from "../src/browser/browser.ledger.ts";
import { historyDir, historySessionDir } from "../src/browser/browser.paths.ts";
import { execVerb, openSession } from "../src/browser/browser.session.ts";
import { reap } from "../src/browser/browser.reap.ts";
import { browserModule } from "../src/server/browser.api.ts";
import { managersSettings } from "../src/config/config.managers.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// test-only values
const BASE = "http://127.0.0.1:4567";
const DAY = 24 * 3_600_000;
let rig: Rig;
let site: PageServer;
let shots: string[][];
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
  shots = [];
  const real = rig.deps.run;
  // The fake agent-browser has no screenshot: this one writes a file where the real one would, and records the flags.
  rig.deps.run = async (argv, stdin) => {
    const at = argv.indexOf("screenshot");
    if (at < 0) return real(argv, stdin);
    shots.push(argv);
    writeFileSync(argv[at + 1]!, "jpeg");
    return { code: 0, out: "", err: "" };
  };
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const TOKEN = "t".repeat(64); // test-only
const get = async (path: string, auth = true) => {
  const req = new Request(`${BASE}${path}`, { headers: auth ? { "x-cm-token": TOKEN } : {} });
  const res = await browserModule.read(undefined as never, new URL(`${BASE}${path}`), req, { token: TOKEN, readOnly: false });
  return res!;
};

describe("thumbnail per navigation", () => {
  test("open and a navigating verb each save a small JPEG under the session's history folder; a click on the same page saves none", async () => {
    const rec = await openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
    await execVerb(rec.id, ["open", `${site.url}/other`], caller(), rig.deps);
    await execVerb(rec.id, ["click", "#go"], caller(), rig.deps);
    await execVerb(rec.id, ["snapshot"], caller(), rig.deps);
    const rows = await sessionTimeline(rec.id);
    expect(rows.map((r) => [r.verb, !!r.thumb])).toEqual([["open", true], ["open", true], ["click", false], ["snapshot", false]]);
    const files = readdirSync(join(historySessionDir(rec.id), "thumbs"));
    expect(files).toHaveLength(2);
    expect(files.every((f) => /^\d+\.jpg$/.test(f))).toBe(true);
    expect(shots[0]).toContain("jpeg");
    expect(shots[0]).toContain(String(THUMB_QUALITY));
  });

  test("a screenshot that fails leaves the row without a thumbnail and the action intact", async () => {
    const rec = await openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
    rig.deps.run = async (argv, stdin) => (argv.includes("screenshot") ? { code: 1, out: "", err: "no page" } : { code: 0, out: "", err: "" });
    const r = await execVerb(rec.id, ["open", `${site.url}/other`], caller(), rig.deps);
    expect(r.code).toBe(0);
    const rows = (await readLedger({ session: rec.id })).rows;
    expect(rows[0]).toMatchObject({ verb: "open", result: "ok" });
    expect(rows[0]!.thumb).toBeUndefined();
  });

  test("isNavigation: navigation verbs, or a changed host+path", () => {
    expect(isNavigation("open", "a.com/x", "a.com/x")).toBe(true);
    expect(isNavigation("click", "a.com/x", "a.com/y")).toBe(true);
    expect(isNavigation("click", "a.com/x", "a.com/x")).toBe(false);
    expect(isNavigation("click", "a.com/x", null)).toBe(false);
  });
});

describe("history listing and reads", () => {
  const put = (session: string, agent: string, profile: string, at: number, thumb?: string) =>
    auditBrowser({ verb: "open", decision: "allow", session, profile, agent, target: "x.com/a", callerId: null, thumb }, new Date(at));

  test("closed sessions stay listed with counts; filters narrow by agent, profile and date", async () => {
    put("b-aaaa-1", "writer", "admin", 1_000_000, "1700000000000.jpg");
    put("b-aaaa-1", "writer", "admin", 2_000_000);
    put("b-bbbb-2", "tester", "demo", 9_000_000);
    const all = await listHistory({}, 20, 0);
    expect(all.total).toBe(2);
    expect(all.sessions.map((s) => [s.id, s.actions, s.thumbs])).toEqual([["b-bbbb-2", 1, 0], ["b-aaaa-1", 2, 1]]);
    expect((await listHistory({ agent: "writer" }, 20, 0)).sessions.map((s) => s.id)).toEqual(["b-aaaa-1"]);
    expect((await listHistory({ profile: "demo" }, 20, 0)).total).toBe(1);
    expect((await listHistory({ from: 5_000_000 }, 20, 0)).sessions.map((s) => s.id)).toEqual(["b-bbbb-2"]);
    expect((await listHistory({}, 1, 1)).sessions.map((s) => s.id)).toEqual(["b-aaaa-1"]);
  });

  test("a session summary adds failed requests, page errors, loop refusals, the last result and how long it ran", async () => {
    const at = (ts: number, over: Partial<Parameters<typeof auditBrowser>[0]> = {}) =>
      auditBrowser({ verb: "click", decision: "allow", session: "b-cccc-3", profile: "admin", agent: "writer", target: "x.com/a", callerId: null, ...over }, new Date(ts));
    at(1_000_000, { step: { net: 2, pageErr: 1 } });
    at(1_030_000, { step: { net: 1 } });
    at(1_090_000, { decision: "deny", result: "denied", note: "loop", step: { loop: 3 } });
    const [s] = (await listHistory({}, 20, 0)).sessions;
    expect(s).toMatchObject({ id: "b-cccc-3", actions: 3, net: 3, pageErr: 1, loops: 1, result: "denied", durationMs: 90_000 });
    // An ended session's last row is its close, which is ok: the chip shows how the work before it went.
    at(1_100_000, { verb: "close" });
    expect((await listHistory({}, 20, 0)).sessions[0]).toMatchObject({ id: "b-cccc-3", result: "denied" });
    put("b-dddd-4", "writer", "admin", 5_000_000);
    expect((await listHistory({}, 20, 0)).sessions.find((x) => x.id === "b-dddd-4")).toMatchObject({ net: 0, pageErr: 0, loops: 0, result: "ok", durationMs: 0 });
  });

  test("GET history lists with live flags, GET history/:id gives the timeline, and thumbs are served as JPEG", async () => {
    put("b-aaaa-1", "writer", "admin", 1_000_000, "1700000000000.jpg");
    mkdirSync(join(historySessionDir("b-aaaa-1"), "thumbs"), { recursive: true });
    writeFileSync(join(historySessionDir("b-aaaa-1"), "thumbs", "1700000000000.jpg"), "jpegbytes");
    const list = (await (await get("/api/browser/history?agent=writer")).json()) as any;
    expect(list).toMatchObject({ total: 1, sessions: [{ id: "b-aaaa-1", live: false, actions: 1 }] });
    const one = (await (await get("/api/browser/history/b-aaaa-1")).json()) as any;
    expect(one.rows).toHaveLength(1);
    expect(one.rows[0].thumb).toBe("1700000000000.jpg");
    const img = await get("/api/browser/history/b-aaaa-1/thumbs/1700000000000.jpg");
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    expect(await img.text()).toBe("jpegbytes");
    // A picture of the page needs the dashboard token like the downloads route: none, a wrong one, or no session context is refused.
    expect((await get("/api/browser/history/b-aaaa-1/thumbs/1700000000000.jpg", false)).status).toBe(403);
    const bad = new Request(`${BASE}/api/browser/history/b-aaaa-1/thumbs/1700000000000.jpg`, { headers: { "x-cm-token": "x".repeat(64) } });
    expect((await browserModule.read(undefined as never, new URL(bad.url), bad, { token: TOKEN, readOnly: false }))!.status).toBe(403);
    expect((await browserModule.read(undefined as never, new URL(bad.url)))!.status).toBe(403);
    expect((await browserModule.read(undefined as never, new URL(bad.url), bad, { token: null, readOnly: true }))!.status).toBe(403);
    expect((await get("/api/browser/history/b-aaaa-1/thumbs/..%2F..%2Fledger.jsonl")).status).toBe(400);
    expect((await get("/api/browser/history/b-aaaa-1/thumbs/5.jpg")).status).toBe(400);
    expect((await get("/api/browser/history/..%2Fx")).status).toBe(400);
  });
});

describe("retention", () => {
  test("browserHistoryDays defaults to 30 and clamps to 1-365", () => {
    expect(managersSettings({}).settings.browserHistoryDays).toBe(30);
    expect(managersSettings({ browserHistoryDays: 0 } as never).settings.browserHistoryDays).toBe(1);
    expect(managersSettings({ browserHistoryDays: 9999 } as never).settings.browserHistoryDays).toBe(365);
  });

  test("purgeHistory removes sessions older than the days, keeps newer ones and live ones, and reap runs it", async () => {
    const now = Date.now();
    const seed = (id: string, ageDays: number) => {
      auditBrowser({ verb: "open", decision: "allow", session: id, profile: "p", agent: "a", target: "x.com/", callerId: null });
      const old = (now - ageDays * DAY) / 1000;
      utimesSync(join(historySessionDir(id), "ledger.jsonl"), old, old);
    };
    seed("b-old-1", 31);
    seed("b-live-2", 40);
    seed("b-new-3", 29);
    expect(await purgeHistory(new Set(["b-live-2"]), now, 30)).toBe(1);
    expect(readdirSync(historyDir()).sort()).toEqual(["b-live-2", "b-new-3"]);
    seed("b-old-4", 31);
    const result = await reap(rig.deps);
    expect(result.history).toBe(2); // b-old-4 and the still-"unlive" b-live-2 (no session file)
    expect(existsSync(historySessionDir("b-new-3"))).toBe(true);
  });
});
