import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readSession, readSessions, removeSession, updateSession } from "../src/browser/browser.registry.ts";
import { IDLE_CLOSE_MS } from "../src/browser/browser.reap.ts";
import { execVerb, openSession } from "../src/browser/browser.session.ts";
import type { BrowserDeps } from "../src/browser/browser.deps.ts";
import type { BrokerOptions } from "../src/server/browser.broker.ts";
import { OPEN_WAIT_MS } from "../src/server/browser.upstream.ts";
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
  for (const fn of cleanups.splice(0).reverse()) await fn(); // the hub's own waits for its `stream disable` calls
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const hub = (b: BrokerOptions = {}, deps: BrowserDeps = rig.deps) => start({ hub: { browser: { deps: () => deps, scanMs: 50, reapMs: SLOW, ...b } } });
const open = (id = "abcdef123456") => openSession({ url: `${site.url}/account`, profile: "admin", task: "check the account page" }, caller(id), rig.deps);
const streamCalls = (sub: string) => rig.fake.calls().filter((c) => c.argv.includes("stream") && c.argv.includes(sub)).length;
type Frame = Record<string, unknown>;
const of = (frames: Frame[], type: string, id?: string) => frames.filter((f) => f.type === type && (id === undefined || f.id === id));
type Client = Awaited<ReturnType<typeof client>>;
/** Acks every bframe once received, as a v2 page does once it drew it. */
function autoAck(c: Client): Client {
  const prev = c.ws.onmessage!;
  c.ws.onmessage = (e) => {
    prev.call(c.ws, e);
    const f = JSON.parse(String(e.data)) as Frame;
    if (f.type === "bframe") c.send({ type: "back", id: f.id, seq: f.seq });
  };
  return c;
}
/** What the broker sent the fake stream besides input: the URL query on connect, acks and config messages. */
const upstreamControl = (id: string): Frame[] => {
  const f = join(rig.fake.dir, "sessions", `${id}.control.jsonl`);
  return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
};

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
  expect(Object.keys(first!)).toEqual(["type", "id", "seq", "data", "w", "h"]); // `app` is only in the Mac's frames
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
  const [stage, thumb] = [autoAck(await client(port)), autoAck(await client(port))];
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

/** An open held at its own `stream disable`, a hub whose agent-browser calls are recorded, and a viewer already subscribed. */
async function viewerDuringOpen(disable: (argv: string[]) => ReturnType<BrowserDeps["run"]>, ageMs = 0) {
  const run = rig.deps.run;
  const gate = Promise.withResolvers<void>();
  let held = false;
  rig.deps.run = async (argv, stdin) => {
    if (!argv.includes("disable")) return run(argv, stdin);
    held = true;
    await gate.promise;
    return disable(argv);
  };
  const broker: string[] = [];
  const port = hub({}, { ...rig.deps, run: async (argv, stdin) => (argv.includes("stream") && broker.push(argv.slice(2).join(" ")), run(argv, stdin)) });
  const opening = open();
  opening.catch(() => {}); // the caller awaits it after `release`
  await until(() => held);
  const id = readSessions()[0]!.id;
  if (ageMs) startedAgo(id, ageMs);
  const c = await client(port);
  c.send({ type: "bsub", id, mode: "thumb" });
  await Bun.sleep(300);
  return { id, c, broker, opening, release: () => gate.resolve() };
}

test("a viewer during an open does not touch the stream before the open ends, then gets its picture", async () => {
  const v = await viewerDuringOpen((argv) => rig.fake.run(argv));
  expect(v.broker).toEqual([]);
  v.release();
  await v.opening;
  await v.c.wait("bframe");
  expect(v.broker).toEqual(["stream enable", "stream status --json"]);
  expect(rig.fake.session(v.id)!.streamPort).not.toBeNull();
});

test("an open undone while a viewer waits ends the view once and never touches the stream", async () => {
  const v = await viewerDuringOpen(async () => ({ code: 1, out: "", err: "✗ boom\n" }));
  v.release();
  await expect(v.opening).rejects.toThrow(/boom/);
  const [error] = await v.c.wait("berror");
  expect(error).toMatchObject({ id: v.id, error: expect.stringContaining("was closed") });
  await Bun.sleep(400);
  expect(of(v.c.frames, "berror").length).toBe(1);
  expect(v.broker).toEqual([]);
});

/** Moves the session's own open back in time: the record openSession wrote, as if `ms` had passed since. */
const startedAgo = (id: string, ms: number) => updateSession(id, (r) => void Object.assign(r, { createdAt: Date.now() - ms, acting: Date.now() - ms, lastAction: "open" }));

test("an open running for longer than a minute still holds the viewer back", async () => {
  const v = await viewerDuringOpen((argv) => rig.fake.run(argv), 90_000);
  expect(v.broker).toEqual([]);
  v.release();
  await v.opening;
  await v.c.wait("bframe");
  expect(of(v.c.frames, "berror")).toEqual([]);
});

test("an open older than any open can be is taken as crashed: one attempt, then the plain error", async () => {
  const s = await open();
  startedAgo(s.id, OPEN_WAIT_MS + 1000);
  const broker: string[] = [];
  const run: BrowserDeps["run"] = async (argv) => (broker.push(argv.slice(2).join(" ")), { code: 1, out: "", err: "✗ no daemon\n" });
  const c = await client(hub({}, { ...rig.deps, run }));
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  const [error] = await c.wait("berror");
  expect(error).toMatchObject({ id: s.id, status: 502, error: expect.stringContaining("no daemon") });
  await Bun.sleep(300);
  expect([of(c.frames, "berror").length, broker]).toEqual([1, ["stream enable"]]);
});

test("the first verb after an open does not make a new viewer wait", async () => {
  const s = await open();
  const run = rig.deps.run;
  const gate = Promise.withResolvers<void>();
  let held = false;
  rig.deps.run = async (argv, stdin) => {
    if (argv.includes("click")) {
      held = true;
      await gate.promise;
    }
    return run(argv, stdin);
  };
  const c = await client(hub());
  const click = execVerb(s.id, ["click", "#slow"], caller(), rig.deps);
  await until(() => held);
  try {
    c.send({ type: "bsub", id: s.id, mode: "thumb" });
    await c.wait("bframe");
  } finally {
    gate.resolve();
    await click;
  }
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

test("ack pacing: bframe seq rises, a stage that does not ack holds 2 frames, an ack releases the newest", async () => {
  rig.fake.setKnobs({ frameMs: 40 });
  const s = await open();
  const port = hub();
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await c.wait("bframe", 2);
  await Bun.sleep(300); // ~7 frames upstream meanwhile
  const held = of(c.frames, "bframe");
  expect(held).toHaveLength(2);
  expect(Number(held[1]!.seq)).toBeGreaterThan(Number(held[0]!.seq));
  c.send({ type: "back", id: s.id, seq: held[1]!.seq });
  await c.wait("bframe", 3);
  expect(Number(of(c.frames, "bframe")[2]!.seq)).toBeGreaterThan(Number(held[1]!.seq) + 1); // the newest, not the next
  expect(upstreamControl(s.id)[0]).toEqual({ type: "query", pacing: "ack", maxFps: 30 });
  expect(upstreamControl(s.id).filter((m) => m.type === "ack").length).toBeGreaterThan(5); // the broker acks upstream as it passes frames on
  c.send({ type: "back", id: s.id, seq: "x" });
  expect((await c.wait("berror"))[0]).toMatchObject({ status: 400 });
});

test("upstream rate follows the viewers: 2 fps for thumbs, the stage's own ask (10, or 30 without one), 2 again when the stage goes", async () => {
  const s = await open();
  const port = hub();
  const c = autoAck(await client(port));
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await c.wait("bframe");
  expect(upstreamControl(s.id)[0]).toEqual({ type: "query", pacing: "ack", maxFps: 2 });
  c.send({ type: "bsub", id: s.id, mode: "stage", maxFps: 10 });
  await until(() => upstreamControl(s.id).some((m) => m.type === "config" && m.maxFps === 10));
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await until(() => upstreamControl(s.id).some((m) => m.type === "config" && m.maxFps === 30));
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await until(() => upstreamControl(s.id).filter((m) => m.type === "config").at(-1)?.maxFps === 2);
  c.send({ type: "bsub", id: s.id, mode: "stage", maxFps: 31 });
  expect((await c.wait("berror"))[0]).toMatchObject({ status: 400, error: expect.stringMatching(/maxFps/) });
});

test("bstate: page state on join and on navigation; the full URL only where the socket may drive", async () => {
  const s = await open();
  const driver = await client(hub());
  const viewer = await client(start({ readOnly: true, hub: { browser: { deps: () => rig.deps, scanMs: 50, reapMs: SLOW } } }), {}, null);
  for (const c of [driver, viewer]) c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await until(() => [driver, viewer].every((c) => of(c.frames, "bstate").some((f) => f.stream === "live")));
  const host = new URL(site.url).host;
  expect(of(driver.frames, "bstate").at(-1)).toMatchObject({ id: s.id, stream: "live", loading: false, tabs: [{ id: "t1", active: true }] });
  await rig.deps.run(["--session", s.id, "open", `${site.url}/?q=secret`]);
  await until(() => of(driver.frames, "bstate").at(-1)?.url === `${site.url}/?q=secret`);
  expect(of(driver.frames, "bstate").at(-1)!.tabs).toEqual([{ id: "t1", title: "test page", url: `${site.url}/?q=secret`, active: true }]);
  await until(() => of(viewer.frames, "bstate").at(-1)?.url === host);
  expect(JSON.stringify(of(viewer.frames, "bstate"))).not.toContain("secret");
});

test("input: a paste as one insert_text, a Meta+A shortcut with its command; bad commands 400", async () => {
  const s = await open();
  const c = await client(hub());
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await c.wait("bframe");
  c.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  const text = "Selamat pagi, apa kabar? 😀";
  const selectAll = { type: "input_keyboard", eventType: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] };
  c.send({ type: "binput", id: s.id, event: selectAll });
  c.send({ type: "binput", id: s.id, event: { type: "input_insert_text", text } });
  await until(() => rig.fake.inputs(s.id).length === 2);
  expect(rig.fake.inputs(s.id)).toEqual([selectAll, { type: "input_insert_text", text }]);
  c.send({ type: "binput", id: s.id, event: { ...selectAll, commands: ["paste"] } });
  expect((await c.wait("berror"))[0]).toMatchObject({ status: 400 });
});

test("an owner-started session nobody is attached to is not handed back; a watched session stays active", async () => {
  const s = await open();
  const stale = Date.now() - IDLE_CLOSE_MS + 30_000; // test-only: 30 s short of the idle close
  updateSession(s.id, (r) => Object.assign(r, { startedBy: "owner", attached: null, lastBeat: stale }));
  const port = hub({ handBackMs: 100, reapMs: 100 });
  const owner = await client(port);
  owner.send({ type: "bsub", id: s.id, mode: "stage" });
  owner.send({ type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner" && readSession(s.id)!.lastBeat > stale + 20_000);
  const watcher = await client(port);
  owner.ws.close();
  await Bun.sleep(400);
  expect(readSession(s.id)).toMatchObject({ control: "owner", controlBy: "dashboard:loopback" });
  expect(of(watcher.frames, "bevent").every((f) => (f.sessions as Frame[])[0]?.handBackAt === null)).toBe(true); // no countdown pushed either
});

test("a thumbnail viewer does not keep a session active: only a stage view refreshes lastBeat", async () => {
  const s = await open();
  const stale = Date.now() - 60_000; // test-only: well short of the idle close
  updateSession(s.id, (r) => void (r.lastBeat = stale));
  const port = hub({ reapMs: 50 });
  const c = await client(port);
  c.send({ type: "bsub", id: s.id, mode: "thumb" });
  await c.wait("bstate");
  await Bun.sleep(300); // several reap ticks
  expect(readSession(s.id)!.lastBeat).toBe(stale);
  c.send({ type: "bsub", id: s.id, mode: "stage" });
  await until(() => readSession(s.id)!.lastBeat > stale);
});

test("an owner-started session with an agent attached stays with the owner while their tab watches; handed back once it is gone", async () => {
  const s = await open();
  // As B's owner open writes it, after an agent attached: held by the owner from the start, never a bcontrol.
  updateSession(s.id, (r) => Object.assign(r, { startedBy: "owner", attached: { callerId: "abcdef123456", agent: "agent" }, control: "owner", controlBy: "dashboard:loopback", ownerSince: Date.now() }));
  const port = hub({ handBackMs: 100 });
  const owner = await client(port);
  owner.send({ type: "bsub", id: s.id, mode: "stage" });
  await owner.wait("bframe");
  await Bun.sleep(500); // several scans and hand-back delays
  expect(readSession(s.id)?.control).toBe("owner");
  owner.ws.close();
  await until(() => readSession(s.id)?.control === "agent");
  expect(readSession(s.id)?.controlBy).toBe("dashboard:auto");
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
