import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { readSession } from "../src/browser/browser.registry.ts";
import { openSession } from "../src/browser/browser.session.ts";
import type { TerminalInput } from "../src/config/config.managers.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { FRAME_BUFFER_LIMIT } from "../src/server/browser.frames.ts";
import { MAX_BUFFERED_BYTES } from "../src/server/managers.hub.ts";
import { keyboardIdOf } from "../src/server/managers.term.ts";
import { createManagersHub, type WsData } from "../src/server/managers.ws.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, fakeHost, ID, phone, start, TOKEN, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Who may drive a browser (the shared input guard: 403 for paired devices unless terminalInput is "paired", and on a
// read-only dashboard), and backpressure: a backed-up socket loses frames, never its terminals or chat feeds.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn(); // the hub's own waits for its `stream disable` calls
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only
const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
type Frame = Record<string, unknown>;
const errors = (frames: Frame[]) => frames.filter((f) => f.type === "berror");

test("a paired device gets 403 on take over and input unless the owner set terminalInput paired", async () => {
  const s = await open();
  let mode: TerminalInput = "loopback";
  const port = start({ lan: true, hub: { terminalInput: () => mode, browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } } });
  const dev = await phone(port);
  const c = await client(port, { cookie: dev.cookie });
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await c.wait("bframe"); // watching is allowed
  c.send({ type: "bcontrol", id: s.id, take: true });
  c.send({ type: "binput", id: s.id, event: { type: "input_text", text: "x" } });
  await c.wait("berror", 2);
  expect(errors(c.frames).map((f) => f.status)).toEqual([403, 403]);
  expect(readSession(s.id)?.control).toBe("agent");
  mode = "paired";
  c.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  expect(readSession(s.id)?.controlBy).toBe(`dashboard:${dev.id}`);
  c.send({ type: "binput", id: s.id, event: { type: "input_text", text: "ok" } });
  await until(() => rig.fake.typed(s.id) === "ok");
});

test("a read-only dashboard shows the browsers but refuses control and input", async () => {
  const s = await open();
  const port = start({ readOnly: true, hub: { browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } } });
  const c = await client(port, {}, null);
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await c.wait("bframe");
  c.send({ type: "bcontrol", id: s.id, take: true });
  expect((await c.wait("berror"))[0]).toMatchObject({ status: 403, error: expect.stringMatching(/read-only/) });
});

/** A hub socket whose send buffer the test sets: a slow reader without a real network. */
function slowSocket(buffered: { bytes: number }) {
  const sent: Frame[] = [];
  const closes: number[] = [];
  const data: WsData = { deviceId: null, by: "loopback", keyboard: keyboardIdOf("loopback"), hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null };
  const ws = { data, readyState: 1, remoteAddress: "127.0.0.1", send: (m: string) => (sent.push(JSON.parse(m)), m.length), getBufferedAmount: () => buffered.bytes, close: (code: number) => void closes.push(code) };
  return { ws: ws as unknown as ServerWebSocket<WsData>, sent, closes };
}

test("a backed-up socket loses browser frames, never the socket, its terminal or its chat feed", async () => {
  rig.fake.setKnobs({ frameMs: 20, frameBytes: 64 * 1024 }); // big frames, fast
  const s = await open();
  const host = fakeHost();
  cleanups.push(host.stop);
  const session = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", 1) };
  const hub = createManagersHub(session, 1, { browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } });
  cleanups.push(() => (hub.stop(), hub.broker.settled())); // like the fixture's: its `stream disable` ends before the rig goes
  const buffered = { bytes: 0 };
  const slow = slowSocket(buffered);
  const say = (f: Frame) => hub.websocket.message!(slow.ws, JSON.stringify(f));
  hub.websocket.open!(slow.ws);
  // The page acks what it drew (v2 ack pacing); the backlog here is the socket's buffer, not missing acks.
  const acks = setInterval(() => { const f = slow.sent.findLast((x) => x.type === "bframe"); if (f) say({ type: "back", id: s.id, seq: f.seq }); }, 20);
  cleanups.push(() => clearInterval(acks));
  say({ type: "hello", token: TOKEN });
  say({ type: "sub", id: ID });
  say({ type: "tsub", id: ID });
  say({ type: "bsub", id: s.id, mode: "stage" });
  await until(() => slow.sent.some((f) => f.type === "pty.snapshot") && slow.sent.some((f) => f.type === "snapshot") && slow.sent.some((f) => f.type === "bframe"));

  buffered.bytes = FRAME_BUFFER_LIMIT + 1; // over the frame limit, under the hub's 1 MiB close
  expect(buffered.bytes).toBeLessThan(MAX_BUFFERED_BYTES);
  const framesBefore = slow.sent.filter((f) => f.type === "bframe").length;
  await until(() => (hub.broker.stats().find((x) => x.id === s.id)?.dropped ?? 0) >= 10);
  expect(slow.sent.filter((f) => f.type === "bframe").length).toBe(framesBefore);
  host.st.term[0]!.push({ type: "pty", managerId: ID, data: Buffer.from("still here").toString("base64") });
  host.st.chat[0]!.push({ type: "ev", managerId: ID, ev: { n: 9 } } as never);
  await until(() => slow.sent.some((f) => f.type === "pty" && Buffer.from(String(f.data), "base64").toString() === "still here"));
  await until(() => slow.sent.some((f) => f.type === "ev"));
  expect(slow.closes).toEqual([]);
  expect([slow.ws.data.subs.has(ID), slow.ws.data.tsubs.has(ID)]).toEqual([true, true]);

  buffered.bytes = 0; // drained: frames flow again
  await until(() => slow.sent.filter((f) => f.type === "bframe").length > framesBefore);
  hub.websocket.close!(slow.ws, 1000, "");
});

test("input to a stalled browser is dropped with 429 instead of piling up", async () => {
  const s = await open();
  const port = start({ hub: { browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } } });
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await c.wait("bframe");
  c.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  await rig.fake.stall(s.id, 3000);
  await Bun.sleep(100);
  const big = "x".repeat(10_000); // one paste = 10k keyDown messages, ~1 MB
  for (let i = 0; i < 5; i++) c.send({ type: "binput", id: s.id, event: { type: "input_text", text: big } });
  await until(() => errors(c.frames).some((f) => f.status === 429));
});
