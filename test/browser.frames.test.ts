import { afterEach, beforeEach, expect, test } from "bun:test";
import { readSession } from "../src/browser/browser.registry.ts";
import { openSession } from "../src/browser/browser.session.ts";
import type { Runner } from "../src/browser/browser.runner.ts";
import { FRAME_BUFFER_LIMIT, openUpstream, sendFrame, type FrameWs, type StreamTab } from "../src/server/browser.frames.ts";
import { toUpstream } from "../src/server/browser.input.ts";
import { mouseInput, scalePoint } from "../src/web/lib/browser.view.ts";
import { MAX_BUFFERED_BYTES } from "../src/server/managers.hub.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, strictDisable, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";

// The upstream's failure cleanup (amendment 2: a stream turned on but unusable is turned off again) and the frame
// backpressure check (what is buffered plus this frame), which keeps frames below the hub's 1 MiB close.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  await site.stop();
  rig.stop();
});

const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
const sub = (argv: string[]) => (argv.includes("stream") ? argv[argv.indexOf("stream") + 1] : null);
/** The fake CLI, except that `stream status` names `port` (nothing usable there). */
const lyingStatus = (port: number): Runner => async (argv) => (sub(argv) === "status" ? { code: 0, out: JSON.stringify({ success: true, data: { enabled: true, port } }), err: "" } : rig.fake.run(argv));
const disables = (id: string) => rig.fake.calls().filter((c) => c.argv.includes(id) && sub(c.argv) === "disable").length;
const ignore = { frame: () => {}, state: () => {}, ended: () => {} };

test("a stream that refuses the connection is turned off again and its port forgotten", async () => {
  const s = await open();
  const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = closed.port!;
  closed.stop(true); // nothing listens there now
  const before = disables(s.id);
  const err = await openUpstream(s.id, lyingStatus(port), ignore).then(() => null, (e: Error) => e.message);
  expect(err).toMatch(/cannot connect to the stream/);
  expect(err).not.toContain(String(port)); // the page sees this text; no stream port in it
  expect(disables(s.id)).toBe(before + 1);
  expect(readSession(s.id)?.streamPort).toBeNull();
  expect(rig.fake.session(s.id)?.streamPort).toBeNull();
});

test("a stream that never answers times out, is closed and turned off again", async () => {
  const s = await open();
  const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); // takes TCP, never upgrades
  try {
    const before = disables(s.id);
    await expect(openUpstream(s.id, lyingStatus(silent.port), ignore, { openMs: 200 })).rejects.toThrow(/did not open within 200 ms/);
    expect(disables(s.id)).toBe(before + 1);
    expect(readSession(s.id)?.streamPort).toBeNull();
  } finally {
    silent.stop(true);
  }
});

test("a status with no port turns the stream off again", async () => {
  const s = await open();
  const noPort: Runner = async (argv) => (sub(argv) === "status" ? { code: 0, out: "{}", err: "" } : rig.fake.run(argv));
  await expect(openUpstream(s.id, noPort, ignore)).rejects.toThrow(/gave no port/);
  expect(rig.fake.session(s.id)?.streamPort).toBeNull();
});

test("a stream turned off elsewhere before stop() is no failure", async () => {
  const s = await open();
  const run = strictDisable(rig.deps.run);
  const up = await openUpstream(s.id, run, ignore);
  await run(["--session", s.id, "stream", "disable"]);
  await up.stop();
  expect(readSession(s.id)?.streamPort).toBeNull();
});

test("a stream already off while abandoning it keeps only the real cause", async () => {
  const s = await open(); // the open left the stream off
  const offStatus: Runner = async (argv) => (sub(argv) === "enable" ? { code: 0, out: "", err: "" } : strictDisable(rig.deps.run)(argv));
  const err = await openUpstream(s.id, offStatus, ignore).then(() => null, (e: Error) => e.message);
  expect(err).toBe(`agent-browser stream status for ${s.id} gave no port`);
});

test("frame size comes from each frame's metadata, the status size only without it; a stage click maps onto it", async () => {
  const s = await open();
  const msgs = [
    { type: "status", viewportWidth: 1280, viewportHeight: 720 }, // agent-browser's default, not the page's size
    { type: "frame", data: "AAAA", metadata: { deviceWidth: 1440, deviceHeight: 813 } },
    { type: "frame", data: "AAAA" }, // no metadata: the status size
  ];
  const stream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("ws only", { status: 426 })),
    websocket: { open: (ws) => msgs.forEach((m) => ws.send(JSON.stringify(m))), message() {} },
  });
  const frames: { w: number; h: number }[] = [];
  const up = await openUpstream(s.id, lyingStatus(stream.port!), { ...ignore, frame: (f) => void frames.push(f) });
  try {
    for (let i = 0; i < 100 && frames.length < 2; i++) await Bun.sleep(20);
    expect(frames.map(({ w, h }) => ({ w, h }))).toEqual([{ w: 1440, h: 813 }, { w: 1280, h: 720 }]);
    // The stage shows the 1440x813 frame at half size; a click at the image's centre is the page's centre.
    const rect = { left: 100, top: 50, width: 720, height: 406.5 };
    const p = scalePoint({ x: 100 + 360, y: 50 + 203.25 }, rect, frames[0]!);
    expect(mouseInput("mousePressed", p)).toMatchObject({ type: "input_mouse", x: 720, y: 407 });
    expect(toUpstream(mouseInput("mousePressed", p))).toEqual([expect.objectContaining({ type: "input_mouse", x: 720, y: 407 })]);
  } finally {
    await up.stop();
    stream.stop(true);
  }
});

test("the upstream asks for ack pacing on the URL, passes seq, url and tabs on, and sends acks and rate changes", async () => {
  const s = await open();
  const REAL_TABS = { type: "tabs", timestamp: 1, tabs: [ // test-only: the shape real agent-browser 0.45.1 sends (spike a)
    { active: false, keep: "throttled", label: null, tabId: "t1", targetId: "A", title: "One", type: "page", url: "http://a.test/one?x=1" },
    { active: true, keep: "throttled", label: null, tabId: "t2", targetId: "B", title: "Two", type: "page", url: "http://a.test/two?y=2" },
  ] };
  const got: string[] = [];
  let query = "";
  const stream = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => ((query = new URL(req.url).search), srv.upgrade(req) ? undefined : new Response("ws only", { status: 426 })),
    websocket: {
      open: (ws) => [REAL_TABS, { type: "frame", seq: 41, data: "AAAA" }, { type: "url", url: "http://a.test/three#h", timestamp: 2 }].forEach((m) => ws.send(JSON.stringify(m))),
      message: (_ws, m) => void got.push(String(m)),
    },
  });
  const frames: unknown[] = [];
  const states: { url?: string; tabs?: StreamTab[] }[] = [];
  const up = await openUpstream(s.id, lyingStatus(stream.port!), { ended: () => {}, frame: (f) => void frames.push(f), state: (x) => void states.push(x) }, { maxFps: 30 });
  try {
    for (let i = 0; i < 100 && states.length < 2; i++) await Bun.sleep(20);
    expect(query).toBe("?pacing=ack&maxFps=30");
    expect(frames).toEqual([{ data: "AAAA", w: 1280, h: 720, seq: 41 }]);
    expect(states).toEqual([
      { url: "http://a.test/two?y=2", tabs: [{ id: "t1", title: "One", url: "http://a.test/one?x=1", active: false }, { id: "t2", title: "Two", url: "http://a.test/two?y=2", active: true }] },
      { url: "http://a.test/three#h" },
    ]);
    up.ack(41);
    up.setFps(2);
    for (let i = 0; i < 100 && got.length < 2; i++) await Bun.sleep(20);
    expect(got.map((m) => JSON.parse(m))).toEqual([{ type: "ack", seq: 41 }, { type: "config", maxFps: 2 }]);
  } finally {
    await up.stop();
    stream.stop(true);
  }
});

/** A socket whose buffered amount the test sets. */
const sock = (buffered: number) => {
  const sent: string[] = [];
  const ws: FrameWs = { readyState: 1, getBufferedAmount: () => buffered, send: (m: string | ArrayBufferView | ArrayBuffer) => (sent.push(String(m)), 1) } as FrameWs;
  return { ws, sent };
};

test("a frame is sent only when what is buffered plus the frame fits under the limit", () => {
  const frame = "x".repeat(200);
  expect(sendFrame(sock(0).ws, frame)).toBe(true);
  expect(sendFrame(sock(FRAME_BUFFER_LIMIT - 200).ws, frame)).toBe(true);
  const near = sock(FRAME_BUFFER_LIMIT - 100); // under the limit itself, but not with this frame
  expect(sendFrame(near.ws, frame)).toBe(false);
  expect(near.sent).toEqual([]);
  expect(sendFrame(sock(0).ws, "x".repeat(FRAME_BUFFER_LIMIT + 1))).toBe(false); // a frame bigger than the limit never goes
  expect(FRAME_BUFFER_LIMIT * 2).toBeLessThan(MAX_BUFFERED_BYTES); // frames can never reach the hub's close
});
