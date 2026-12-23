import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { captureThumb } from "../src/browser/browser.history.ts";
import { claimAttach } from "../src/browser/browser.owner.ts";
import { historyDir } from "../src/browser/browser.paths.ts";
import { IDLE_CLOSE_MS, reapReason, VIDEO_IDLE_CLOSE_MS } from "../src/browser/browser.reap.ts";
import { readSession, readSessions, updateSession } from "../src/browser/browser.registry.ts";
import { execVerb, openSession } from "../src/browser/browser.session.ts";
import { browserPageTool } from "../src/mcp/mcp.browser.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import { markActor } from "../src/server/access.guard.ts";
import { isWriteRoute } from "../src/server/api.routes.ts";
import { browserApiDeps, browserModule } from "../src/server/browser.api.ts";
import { SDP_MAX_CHARS, STATS_BODY_MAX } from "../src/server/browser.video.api.ts";
import { appendVideoStats, STATS_FILE_MAX_BYTES, videoStatsPath } from "../src/server/video.stats.ts";
import { savePage } from "../src/server/browser.upstream.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";

// /api/browser/video: the owner's one private short-video session.

useTempHome();
// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4567;
const SESSION: WriteSession = { token: TOKEN, readOnly: false };
const BASE = `http://127.0.0.1:${PORT}`;

let rig: Rig;
let ran: string[][];
let local: PageServer;
const savedDeps = browserApiDeps.deps;
beforeEach(async () => {
  rig = makeRig();
  ran = [];
  local = await startPage();
  const real = rig.deps.run;
  rig.deps.run = async (argv, stdin) => {
    ran.push(argv);
    // The fake has no viewport, eval or arrow keys; and no test may load a real site.
    if (["viewport", "eval", "press"].some((v) => argv.includes(v))) return { code: 0, out: "", err: "" };
    return real(argv.map((a) => (a.startsWith("https://") ? `${local.url}/account` : a)), stdin);
  };
  browserApiDeps.deps = () => rig.deps;
});
afterEach(async () => {
  browserApiDeps.deps = savedDeps;
  await local.stop();
  rig.stop();
});

function req(method: string, path: string, body?: unknown, agent = false): Request {
  const r = new Request(`${BASE}${path}`, {
    method,
    headers: { origin: BASE, "x-cm-token": TOKEN, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (agent) markActor(r, "manager:abcdef123456");
  return r;
}
const write = async (path: string, body: unknown, agent = false) => {
  const res = await browserModule.write(req("POST", path, body, agent), undefined as never, path, SESSION, PORT);
  return { status: res.status, body: (await res.json()) as any };
};
const read = async (path: string, agent = false) => {
  const r = req("GET", path, undefined, agent);
  const res = (await browserModule.read(undefined as never, new URL(r.url), r, SESSION))!;
  return { status: res.status, body: (await res.json()) as any };
};
const start = (site = "tiktok") => write("/api/browser/video", { site });
/** The verb and its words of each call made to one session, without the launch flags. */
const verbs = (verb: string) => ran.filter((a) => a.includes(verb)).map((a) => a.slice(a.indexOf(verb)));

test("start opens one owner session on the video profile at 500x890, and the list marks it", async () => {
  expect(isWriteRoute("POST", "/api/browser/video")).toBe(true);
  expect(isWriteRoute("POST", "/api/browser/video/act")).toBe(true);
  expect((await read("/api/browser/video")).body).toBeNull();
  const { status, body } = await start();
  expect({ status, error: body.error }).toEqual({ status: 200, error: undefined });
  expect(body.site).toBe("tiktok");
  expect(readSession(body.id)).toMatchObject({ profile: "video", startedBy: "owner", control: "owner" });
  expect(verbs("open")).toEqual([["open", "https://www.tiktok.com/foryou"]]);
  expect(verbs("viewport")).toEqual([["viewport", "500", "890"]]);
  expect((await read("/api/browser/video")).body).toEqual({ id: body.id, site: "tiktok" });
  expect((await read("/api/browser/sessions")).body.sessions[0].video).toBe(true);
  expect((await start("nope")).status).toBe(400);
});

test("a running session is reused, and goes to another site only when the site differs", async () => {
  const first = (await start()).body;
  expect((await start()).body).toEqual(first);
  expect(verbs("open")).toHaveLength(1);
  expect((await start("youtube")).body).toEqual({ id: first.id, site: "youtube" });
  expect(verbs("open").at(-1)).toEqual(["open", "https://www.youtube.com/shorts"]);
  expect(readSessions()).toHaveLength(1);
});

test("two calls at once give one session", async () => {
  const [a, b] = await Promise.all([start(), start()]);
  expect(a.body).toEqual(b.body);
  expect(readSessions()).toHaveLength(1);
});

test("act pauses and plays the videos and presses the arrows", async () => {
  expect((await write("/api/browser/video/act", { act: "next" })).status).toBe(404);
  await start();
  ran = [];
  for (const act of ["pause", "play", "next", "prev"]) expect((await write("/api/browser/video/act", { act })).body).toEqual({ ok: true });
  expect(ran.map((a) => a[2])).toEqual(["eval", "eval", "press", "press"]);
  expect(ran[0]![3]).toContain("v.pause()");
  expect(ran[1]![3]).toContain("v.play()");
  expect(ran.slice(2).map((a) => a[3])).toEqual(["ArrowDown", "ArrowUp"]);
  expect((await write("/api/browser/video/act", { act: "stop" })).status).toBe(400);
});

test("stream: the page's offer and key, the answer over stdin, 409 on another key, size limit", async () => {
  const offerPath = "/api/browser/video/stream";
  const answerPath = `${offerPath}/answer`;
  expect(isWriteRoute("POST", offerPath)).toBe(true);
  expect(isWriteRoute("POST", answerPath)).toBe(true);
  expect((await write(offerPath, {})).status).toBe(404);
  await start();
  const scripts: string[] = [];
  let pageKey = "";
  let sdp = "v=0 offer";
  const run = rig.deps.run;
  rig.deps.run = async (argv, stdin) => {
    if (!argv.includes("--stdin")) return run(argv, stdin);
    scripts.push(stdin!);
    expect(argv.join(" ")).not.toContain("v=0");
    const offering = stdin!.includes("createOffer");
    if (offering) pageKey = /key: "([^"]+)"/.exec(stdin!)![1]!;
    const result = offering ? { type: "offer", sdp } : stdin!.includes(`!== "${pageKey}"`);
    return { code: 0, out: JSON.stringify({ data: { result } }), err: "" };
  };
  const offered = await write(offerPath, {});
  expect(offered.body).toEqual({ offer: { type: "offer", sdp: "v=0 offer" }, key: pageKey });
  const answer = { type: "answer", sdp: "v=0 answer" };
  expect((await write(answerPath, { key: pageKey, answer })).body).toEqual({ ok: true });
  expect((await write(answerPath, { key: "old", answer })).status).toBe(409);
  const before = scripts.length;
  for (const body of [{ key: pageKey }, { answer }, { key: pageKey, answer: { type: "offer", sdp: "v=0" } }, { key: pageKey, answer: { type: "answer", sdp: "x".repeat(SDP_MAX_CHARS + 1) } }]) {
    expect((await write(answerPath, body)).status).toBe(400);
  }
  expect(scripts).toHaveLength(before);
  sdp = "x".repeat(SDP_MAX_CHARS + 1);
  expect((await write(offerPath, {})).status).toBe(502);
  expect((await write(offerPath, {}, true)).status).toBe(403);
  expect((await write(answerPath, { key: pageKey, answer }, true)).status).toBe(403);
});

test("lag numbers: owner only, bounded known fields, one private line per post", async () => {
  const path = "/api/browser/video/stats";
  const body = { windows: [{ t: 5, state: "bad", video: { freezes: 1, title: "x" }, audio: {}, net: { path: "host", ip: "10.0.0.1" }, tab: { hidden: false }, userAgent: "x" }] };
  expect(isWriteRoute("POST", path)).toBe(true);
  expect((await write(path, body)).status).toBe(404);
  await start();
  expect((await write(path, body, true)).status).toBe(403);
  for (const bad of [{}, { windows: [{ t: "5", state: "bad" }] }]) expect((await write(path, bad)).status).toBe(400);
  expect((await write(path, { windows: ["x".repeat(STATS_BODY_MAX)] })).status).toBe(413);
  expect(existsSync(videoStatsPath())).toBe(false);
  expect((await write(path, body)).body).toEqual({ ok: true });
  const line = JSON.parse(readFileSync(videoStatsPath(), "utf8").trim());
  expect(line.windows).toEqual([{ t: 5, state: "bad", video: { freezes: 1 }, audio: {}, net: { path: "host" }, tab: { hidden: false } }]);
  expect(Object.keys(line)).toEqual(["at", "windows"]);
  expect(statSync(videoStatsPath()).mode & 0o777).toBe(0o600);
});

test("the lag file drops its oldest half when full; a write that fails still answers", async () => {
  const file = videoStatsPath();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Array.from({ length: 300 }, (_, i) => `{"n":${i},"pad":"${"x".repeat(1000)}"}\n`).join(""), { mode: 0o644 });
  appendVideoStats({}, 0, file);
  const lines = readFileSync(file, "utf8").trim().split("\n");
  expect(statSync(file).size).toBeLessThan(STATS_FILE_MAX_BYTES / 2 + 200);
  expect(lines.at(-2)).toStartWith(`{"n":299,`);
  expect(lines.length).toBeGreaterThan(100);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  await start();
  rmSync(file);
  mkdirSync(file);
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (m: string) => void warned.push(m);
  const res = await write("/api/browser/video/stats", { windows: [{ t: 1, state: "ok" }] });
  console.warn = warn;
  rmSync(file, { recursive: true });
  expect([res.status, warned.length]).toEqual([200, 1]);
});

test("the video browser is launched muted and may start sound", async () => {
  await start();
  const args = ran.find((a) => a.includes("open"))!;
  expect(args[args.indexOf("--args") + 1]).toContain("--mute-audio");
  expect(args[args.indexOf("--args") + 1]).toContain("--autoplay-policy=no-user-gesture-required");
});

test("agents are refused: API, attach, profile, verbs and the browser_page tool", async () => {
  expect((await write("/api/browser/video", { site: "tiktok" }, true)).status).toBe(403);
  const { id } = (await start()).body;
  expect((await write("/api/browser/video/act", { act: "pause" }, true)).status).toBe(403);
  expect((await read("/api/browser/video", true)).status).toBe(403);
  expect(claimAttach(id, caller())).toBeNull();
  expect(openSession({ url: "http://localhost:1/", profile: "video" }, caller(), rig.deps)).rejects.toThrow("agents never use it");
  ran = [];
  expect((await execVerb(id, ["snapshot"], caller(), rig.deps)).err).toContain("agents never use it");
  const tool = browserPageTool({ managerId: "abcdef123456", call: async () => ({}) }, { deps: () => rig.deps });
  expect((await tool.handler({ op: "look", session: id })).isError).toBe(true);
  expect((await tool.handler({ op: "look" })).isError).toBe(true);
  expect(ran).toEqual([]);
});

test("nothing of what he watches is saved: no address, title, thumbnail, history or audit row", async () => {
  const { id } = (await start()).body;
  savePage(id, { url: "https://www.tiktok.com/@someone/video/1", tabs: [{ active: true, title: "A clip" } as never], stream: "live" as never, loading: false });
  expect(await captureThumb(id, Date.now(), rig.deps)).toBeNull();
  await write("/api/browser/video/act", { act: "next" });
  expect(readSession(id)).toMatchObject({ url: "about:blank", videoSite: "tiktok" });
  expect(readSession(id)!.title).toBeUndefined();
  const res = await browserModule.write(req("DELETE", `/api/browser/sessions/${id}`), undefined as never, `/api/browser/sessions/${id}`, SESSION, PORT);
  expect(res.status).toBe(200);
  expect(existsSync(historyDir())).toBe(false);
  expect(existsSync(policyAuditFilePath())).toBe(false);
});

test("idle: closed after 30 minutes, not 15", async () => {
  const { id } = (await start()).body;
  updateSession(id, (s) => void (s.createdAt = s.lastBeat = 0));
  const at = (ms: number) => reapReason(readSession(id)!, { ...rig.deps, now: () => ms, pidAlive: () => true });
  expect(await at(IDLE_CLOSE_MS + 1000)).toBeNull();
  expect(await at(VIDEO_IDLE_CLOSE_MS)).toBe("idle");
});
