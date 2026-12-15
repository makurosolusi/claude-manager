import { afterEach, beforeEach, expect, test } from "bun:test";
import { readSession } from "../src/browser/browser.registry.ts";
import { openSession } from "../src/browser/browser.session.ts";
import type { Runner } from "../src/browser/browser.runner.ts";
import { FRAME_BUFFER_LIMIT, openUpstream, sendFrame, type FrameWs } from "../src/server/browser.frames.ts";
import { MAX_BUFFERED_BYTES } from "../src/server/managers.hub.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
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
const ignore = { frame: () => {}, ended: () => {} };

test("a stream that refuses the connection is turned off again and its port forgotten", async () => {
  const s = await open();
  const closed = Bun.serve({ port: 0, fetch: () => new Response("") });
  const port = closed.port!;
  closed.stop(true); // nothing listens there now
  const before = disables(s.id);
  await expect(openUpstream(s.id, lyingStatus(port), ignore)).rejects.toThrow(/cannot connect to the stream/);
  expect(disables(s.id)).toBe(before + 1);
  expect(readSession(s.id)?.streamPort).toBeNull();
  expect(rig.fake.session(s.id)?.streamPort).toBeNull();
});

test("a stream that never answers times out, is closed and turned off again", async () => {
  const s = await open();
  const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } }); // takes TCP, never upgrades
  try {
    const before = disables(s.id);
    await expect(openUpstream(s.id, lyingStatus(silent.port), ignore, 200)).rejects.toThrow(/did not open within 200 ms/);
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
