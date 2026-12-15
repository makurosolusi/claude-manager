import { afterEach, beforeEach, expect, test } from "bun:test";
import { readSession, removeSession } from "../src/browser/browser.registry.ts";
import { openSession } from "../src/browser/browser.session.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import type { BrokerOptions } from "../src/server/browser.broker.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { cleanups, client, start, until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The browser broker on the real hub socket, over the fake agent-browser: one upstream per watched session, the last
// frame for a late viewer, thumb vs stage rates, input only under owner control, take over / hand back, bevent, reap.

useTempHome();
let rig: Rig;
let site: PageServer;
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  await Bun.sleep(50); // let the broker's `stream disable` calls finish before the fake goes
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const hub = (b: BrokerOptions = {}, deps: BrowserDeps = rig.deps) => start({ hub: { browser: { deps: () => deps, scanMs: 50, reapMs: SLOW, ...b } } });
const open = (id = "abcdef123456") => openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller(id), rig.deps);
const streamCalls = (sub: string) => rig.fake.calls().filter((c) => c.argv.includes("stream") && c.argv.includes(sub)).length;
type Frame = Record<string, unknown>;
const of = (frames: Frame[], type: string, id?: string) => frames.filter((f) => f.type === type && (id === undefined || f.id === id));

test("one upstream for every viewer: enabled on the first, the last frame for a late one, disabled after the last", async () => {
  rig.fake.setKnobs({ frameMs: 0 }); // only the frame sent on connect: b can only get the kept one
  const s = await open();
  const port = hub();
  const [a, b] = [await client(port), await client(port)];
  a.send({ type: "bsub", id: s.id, mode: "stage" });
  await a.wait("bframe");
  expect(readSession(s.id)?.streamPort).toBe(rig.fake.session(s.id)!.streamPort!);
  b.send({ type: "bsub", id: s.id, mode: "thumb" });
  const [first] = await b.wait("bframe");
  expect(first).toMatchObject({ type: "bframe", id: s.id, w: 1280, h: 720 });
  expect(Buffer.from(String(first!.data), "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8])); // a JPEG
  expect(streamCalls("enable")).toBe(1);
  a.send({ type: "bunsub", id: s.id });
  await Bun.sleep(100);
  expect(streamCalls("disable")).toBe(1); // only openSession's own; b still watches
  b.send({ type: "bunsub", id: s.id });
  await until(() => streamCalls("disable") === 2);
  await until(() => rig.fake.session(s.id)!.streamPort === null && readSession(s.id)!.streamPort === null);
});

test("a thumb gets at most one frame a second, the stage every frame; bandwidth per viewer at a known rate", async () => {
  const FRAME_BYTES = 8700; // test-only: the real stream's ~8.7 KB JPEG (wave 0, S3)
  const FPS = 10;
  rig.fake.setKnobs({ frameMs: 1000 / FPS, frameBytes: FRAME_BYTES });
  const s = await open();
  const port = hub();
  const [stage, thumb] = [await client(port), await client(port)];
  stage.send({ type: "bsub", id: s.id, mode: "stage" });
  thumb.send({ type: "bsub", id: s.id, mode: "thumb" });
  await stage.wait("bframe");
  const t0 = Date.now();
  const mark = [of(stage.frames, "bframe").length, of(thumb.frames, "bframe").length];
  await Bun.sleep(2000);
  const secs = (Date.now() - t0) / 1000;
  const got = (frames: Frame[], from: number) => of(frames, "bframe").slice(from);
  const bytes = (fs: Frame[]) => fs.reduce((n, f) => n + JSON.stringify(f).length, 0);
  const [st, th] = [got(stage.frames, mark[0]!), got(thumb.frames, mark[1]!)];
  expect(st.length / secs).toBeGreaterThan(FPS * 0.6);
  expect(th.length / secs).toBeLessThanOrEqual(1.5);
  expect(th.length).toBeGreaterThanOrEqual(1);
  const perFrame = Math.ceil(FRAME_BYTES / 3) * 4; // base64
  expect(bytes(st) / secs).toBeLessThan(perFrame * FPS * 1.3);
  expect(bytes(th) / secs).toBeLessThan(perFrame * 1.6);
});

test("switching a viewer between thumb and stage keeps the one upstream (opening and closing the stage)", async () => {
  const s = await open();
  const port = hub();
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await c.wait("bframe");
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await Bun.sleep(200);
  expect([streamCalls("enable"), streamCalls("disable")]).toEqual([1, 1]); // the open's own disable only
});

test("a thumb still gets the newest frame when the page goes idle inside its second", async () => {
  rig.fake.setKnobs({ frameMs: 0 });
  const s = await open();
  const port = hub({ thumbMs: 300 });
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await c.wait("bframe"); // the open's first frame
  const ctl = rig.fake.session(s.id)!.ctl;
  for (let i = 0; i < 3; i++) await fetch(`http://127.0.0.1:${ctl}/frame`, { method: "POST" });
  await c.wait("bframe", 2); // one trailing frame, not three
  await Bun.sleep(400);
  expect(of(c.frames, "bframe").length).toBe(2);
});

test("input: 409 while the agent has control; relayed (click, wheel, paste per character) once the owner takes over", async () => {
  const s = await open();
  const port = hub();
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await c.wait("bframe");
  const click = { type: "input_mouse", eventType: "mousePressed", x: 10, y: 20, button: "left", clickCount: 1 };
  c.send({ type: "binput", id: s.id, event: click });
  expect((await c.wait("berror"))[0]).toMatchObject({ id: s.id, status: 409 });
  c.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  expect(readSession(s.id)?.controlBy).toBe("dashboard:loopback");
  c.send({ type: "binput", id: s.id, event: click });
  c.send({ type: "binput", id: s.id, event: { type: "input_mouse", eventType: "mouseWheel", x: 5, y: 5, deltaX: 0, deltaY: 120 } });
  c.send({ type: "binput", id: s.id, event: { type: "input_text", text: "héllo 👋" } });
  await until(() => rig.fake.typed(s.id) === "héllo 👋" && rig.fake.wheelY(s.id) === 120);
  expect(rig.fake.inputs(s.id)[0]).toMatchObject(click);
  c.send({ type: "binput", id: s.id, event: { type: "input_text", text: "" } });
  c.send({ type: "binput", id: s.id, event: { type: "insertText", text: "x" } });
  await c.wait("berror", 3);
  expect(of(c.frames, "berror").slice(1).map((f) => f.status)).toEqual([400, 400]);
  c.send({ type: "bcontrol", id: s.id, take: false });
  await until(() => readSession(s.id)?.control === "agent");
  c.send({ type: "binput", id: s.id, event: click });
  await c.wait("berror", 4);
  expect(of(c.frames, "berror")[3]).toMatchObject({ status: 409 });
});

test("bevent: the list on every change, with no pids, ports or caller ids; a closed session's viewers get one berror", async () => {
  const s = await open();
  const port = hub();
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await c.wait("bevent");
  const second = await open("fedcba987654");
  await until(() => of(c.frames, "bevent").some((f) => (f.sessions as unknown[]).length === 2));
  const view = (of(c.frames, "bevent").at(-1)!.sessions as Frame[]).find((v) => v.id === second.id)!;
  expect(view).toMatchObject({ id: second.id, profile: "admin", control: "agent", handBackAt: null, streamPort: null, daemonPid: null });
  expect(view.owner).toEqual({ callerId: null, agent: "agent", task: "check the account page" });
  await rig.deps.run(["--session", s.id, "close"]); // closed by another process: its file goes
  removeSession(s.id);
  // Its stream closes first (502, live view ended), or the file goes first (404); either way the view ends once.
  await until(() => of(c.frames, "berror", s.id).length === 1);
  expect([404, 502]).toContain(of(c.frames, "berror", s.id)[0]!.status as number);
  await until(() => (of(c.frames, "bevent").at(-1)!.sessions as unknown[]).length === 1);
});

test("the owner's last tab gone: bevent shows the countdown, then control goes back to the agent", async () => {
  const s = await open();
  const port = hub({ handBackMs: 300 });
  const [owner, watcher] = [await client(port), await client(port)];
  owner.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  await Bun.sleep(100);
  expect(of(watcher.frames, "bevent").at(-1)!.sessions).toMatchObject([{ id: s.id, control: "owner", handBackAt: null }]);
  owner.ws.close();
  await until(() => of(watcher.frames, "bevent").some((f) => typeof (f.sessions as Frame[])[0]?.handBackAt === "number"));
  expect(readSession(s.id)?.control).toBe("owner");
  await until(() => readSession(s.id)?.control === "agent");
  expect(readSession(s.id)?.controlBy).toBe("dashboard:auto");
  await until(() => (of(watcher.frames, "bevent").at(-1)!.sessions as Frame[])[0]?.handBackAt === null);
});

test("a new owner tab taking over in time stops the countdown", async () => {
  const s = await open();
  const port = hub({ handBackMs: 300 });
  const first = await client(port);
  first.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  first.ws.close();
  await Bun.sleep(100);
  const again = await client(port);
  again.send({ type: "bcontrol", id: s.id, take: true });
  await Bun.sleep(400);
  expect(readSession(s.id)?.control).toBe("owner");
});

test("the reap tick closes a session whose daemon died and pushes the change", async () => {
  const s = await open();
  const port = hub({ reapMs: 100 }, { ...rig.deps, now: () => Date.now() + 2 * 60_000 }); // past the launch grace
  const c = await client(port);
  await until(() => of(c.frames, "bevent").length > 0);
  rig.fake.stopAll();
  await until(() => readSession(s.id) === null);
  await until(() => (of(c.frames, "bevent").at(-1)!.sessions as unknown[]).length === 0);
});

test("bad browser frames are refused with 400 or 404, the socket stays open", async () => {
  await open();
  const port = hub();
  const c = await client(port);
  c.send({ type: "bsub", id: "../../etc", mode: "thumb" });
  c.send({ type: "bsub", id: "b-nobody-1", mode: "thumb" });
  c.send({ type: "bsub", id: "b-abcdef12-1", mode: "huge" });
  c.send({ type: "bcontrol", id: "b-abcdef12-1", take: "yes" });
  await c.wait("berror", 4);
  expect(of(c.frames, "berror").map((f) => f.status)).toEqual([400, 404, 400, 400]);
  c.send({ type: "ping" });
  await c.wait("pong");
});
