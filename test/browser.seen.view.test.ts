import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Server } from "bun";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { debugPortOf, isSeenId, localOnly, readSeen,userDataDirOf, type SeenBrowser } from "../src/browser/browser.seen.ts";
import type { PsRow } from "../src/machine/process.scan.ts";
import { createBroker } from "../src/server/browser.broker.ts";
import type { UpstreamFrame } from "../src/server/browser.frames.ts";
import { openSeenUpstream, pagesOf, realSeenViewDeps, SEEN_CDP_METHODS, seenCdpMessage, seenPort, type SeenViewDeps } from "../src/server/browser.seen.view.ts";
import { keyboardIdOf, type TermWs } from "../src/server/managers.term.ts";
import { processCommandOf } from "../src/system/proc.info.ts";
import { makeRig, type Rig } from "./browser/session.deps";
import { until } from "./managers.term.fixture.ts";

// The read-only live view of a detected browser (T-501), against a fake CDP server (Bun.serve on an ephemeral
// loopback port), never a real browser: only the allowed CDP methods go out, the port and pid are checked first, and
// through the broker a seen id can be watched but never driven.

let rig: Rig;
let cdp: FakeCdp;
const stops: (() => void)[] = [];
beforeEach(() => {
  rig = makeRig();
  cdp = fakeCdp();
});
afterEach(async () => {
  for (const fn of stops.splice(0).reverse()) fn();
  cdp.server.stop(true);
  await Bun.sleep(20);
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const JPEG = "/9j/AAAA"; // test-only: a frame's base64 body
const PAGES = [
  { id: "P1", type: "page", title: "Inbox", url: "https://mail.example.com/inbox", webSocketDebuggerUrl: "ws://10.0.0.9:1/evil" },
  { id: "W1", type: "service_worker", title: "sw", url: "https://mail.example.com/sw.js" },
  { id: "P2", type: "page", title: "Other", url: "https://other.example.com/" },
];

interface FakeCdp { server: Server<unknown>; port: number; methods: string[]; paths: string[]; closed: () => boolean }
/** A fake Chrome debug endpoint: /json/version, /json/list, and a page socket that answers startScreencast with frames. */
function fakeCdp(): FakeCdp {
  const methods: string[] = [];
  const paths: string[] = [];
  let closed = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const path = new URL(req.url).pathname;
      paths.push(path);
      if (path === "/json/version") return Response.json({ Browser: "Chrome/130" });
      if (path === "/json/list") return Response.json(PAGES);
      if (path.startsWith("/devtools/page/") && srv.upgrade(req)) return undefined;
      return new Response("not found", { status: 404 });
    },
    websocket: {
      message(ws, raw) {
        const m = JSON.parse(String(raw)) as { method: string };
        methods.push(m.method);
        if (m.method === "Page.startScreencast" || m.method === "Page.screencastFrameAck") {
          ws.send(JSON.stringify({ method: "Page.screencastFrame", params: { data: JPEG, sessionId: methods.length, metadata: { deviceWidth: 1200, deviceHeight: 800 } } }));
        }
      },
      close() {
        closed = true;
      },
    },
  });
  return { server, port: server.port!, methods, paths, closed: () => closed };
}

const rec = (over: Partial<SeenBrowser> = {}): SeenBrowser => ({
  id: "b-seen-1", pid: 4242, command: `chrome --remote-debugging-port=${cdp.port}`, kind: "chrome-debug-port", port: cdp.port, startedAt: null,
  starter: { claudePid: null, agentType: null, session: null, cwd: null }, firstSeen: 1, lastSeen: 1, ...over,
});
const deps = (r: SeenBrowser, command: string | null = r.command): SeenViewDeps => ({ readSeen: () => [r], commandOf: () => command, listensOn: realSeenViewDeps.listensOn, fetch: (u, i) => fetch(u, i) });

/** A Chrome that picked its own port: a profile folder (its name has a space) and, unless `file` is null, the port file in it. */
function ownPort(file: string | null, pid = process.pid) {
  const dir = mkdtempSync(join(tmpdir(), "seen profile "));
  stops.push(() => rmSync(dir, { recursive: true, force: true }));
  if (file !== null) writeFileSync(join(dir, "DevToolsActivePort"), file);
  const r = rec({ pid, port: null, command: `chrome --remote-debugging-port=0 --user-data-dir=${dir} about:blank` });
  return { dir, r };
}
const noEvents = { frame: () => {}, state: () => {}, ended: () => {} };

test("only the screencast methods may be sent; input, navigation, script and close are refused", () => {
  expect([...SEEN_CDP_METHODS].sort()).toEqual(["Page.screencastFrameAck", "Page.startScreencast", "Page.stopScreencast"]);
  for (const m of SEEN_CDP_METHODS) expect(JSON.parse(seenCdpMessage(1, m))).toMatchObject({ id: 1, method: m });
  for (const m of ["Input.dispatchMouseEvent", "Input.insertText", "Page.navigate", "Runtime.evaluate", "Target.close", "Browser.close", "Page.reload", "Target.activateTarget"]) {
    expect(() => seenCdpMessage(1, m)).toThrow(`may not send ${m}`);
  }
});

test("a port counts only when it listens on this machine alone", () => {
  expect(localOnly("chrome --remote-debugging-port=9222")).toBe(true);
  expect(localOnly("chrome --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222")).toBe(true);
  expect(localOnly("chrome --remote-debugging-address=0.0.0.0 --remote-debugging-port=9222")).toBe(false);
  expect(debugPortOf("chrome --remote-debugging-port=9222")).toBe(9222);
  expect(debugPortOf("chrome --remote-debugging-port=0")).toBe(0);
  expect(debugPortOf("chrome --remote-debugging-port=70000")).toBeNull();
  expect(debugPortOf("chrome --remote-debugging-pipe")).toBeNull();
  expect(isSeenId("b-seen-12")).toBe(true);
  expect(isSeenId("b-1")).toBe(false);
});

test("the port is checked again against the pid before any connection", async () => {
  const r = rec();
  expect(await seenPort(r.id, deps(r))).toBe(cdp.port);
  await expect(seenPort("b-seen-9", deps(r))).rejects.toThrow("no detected browser b-seen-9");
  await expect(seenPort(r.id, deps(rec({ kind: "chrome-debug-pipe" })))).rejects.toThrow("started without a debugging port");
  await expect(seenPort(r.id, deps(r, null))).rejects.toThrow("no longer the browser that was detected");
  await expect(seenPort(r.id, deps(r, "chrome --remote-debugging-port=1"))).rejects.toThrow("no longer the browser that was detected");
  expect(cdp.paths).toEqual([]); // nothing was contacted
});

test("a port opened to every address is watched only when the recorded pid is the one listening", async () => {
  // This test process is the fake CDP server, so it is the listener; `other` is not.
  const command = `chrome --remote-debugging-address=0.0.0.0 --remote-debugging-port=${cdp.port}`;
  const wide = rec({ command, pid: process.pid });
  expect(await seenPort(wide.id, deps(wide))).toBe(cdp.port);
  const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { stdout: "ignore", stderr: "ignore" });
  stops.push(() => other.kill());
  const not = rec({ command, pid: other.pid });
  await expect(openSeenUpstream(not.id, noEvents, { deps: deps(not) })).rejects.toThrow("is not the one listening");
  expect(cdp.paths).toEqual([]);
});

test("lsof's every-address listener counts, for a fixed port and for port 0", async () => {
  const open = Bun.serve({ hostname: "0.0.0.0", port: 0, fetch: () => new Response() });
  stops.push(() => open.stop(true));
  expect(await realSeenViewDeps.listensOn(process.pid, open.port!)).toBe(true);
  const { dir } = ownPort(`${open.port}\n`);
  const r = rec({ pid: process.pid, port: null, command: `chrome --remote-debugging-address=0.0.0.0 --remote-debugging-port=0 --user-data-dir=${dir}` });
  expect(await seenPort(r.id, deps(r))).toBe(open.port!);
});

test("the user data folder may hold spaces and be followed by flags or a page address", () => {
  expect(userDataDirOf("chrome --user-data-dir=/tmp/a b --headless")).toBe("/tmp/a b");
  expect(userDataDirOf("chrome --user-data-dir=/tmp/a b about:blank")).toBe("/tmp/a b");
  expect(userDataDirOf("chrome --remote-debugging-port=0")).toBeNull();
});

test("port 0: the picture comes from the port Chrome wrote into its folder", async () => {
  const { r } = ownPort(`${cdp.port}\n/devtools/browser/abc\n`);
  const frames: UpstreamFrame[] = [];
  const up = await openSeenUpstream(r.id, { ...noEvents, frame: (f) => frames.push(f) }, { deps: deps(r), frameMs: 0, listMs: SLOW });
  await until(() => frames.length >= 1);
  await up.stop();
});

test("port 0: a port another process listens on is refused before any connection", async () => {
  const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { stdout: "ignore", stderr: "ignore" });
  stops.push(() => other.kill());
  const { r } = ownPort(`${cdp.port}\n`, other.pid);
  await expect(openSeenUpstream(r.id, noEvents, { deps: deps(r) })).rejects.toThrow("is not the one listening");
  expect(cdp.paths).toEqual([]);
});

test("port 0: a symlink, a big file or rubbish is refused", async () => {
  for (const bad of ["abc\n", "0\n", "70000\n", `${cdp.port}x\n`, `${cdp.port}\n${"x".repeat(2000)}`]) {
    const { r } = ownPort(bad);
    await expect(seenPort(r.id, deps(r))).rejects.toThrow("DevToolsActivePort");
  }
  const real = ownPort(`${cdp.port}\n`);
  const link = ownPort(null);
  symlinkSync(join(real.dir, "DevToolsActivePort"), join(link.dir, "DevToolsActivePort"));
  await expect(seenPort(link.r.id, deps(link.r))).rejects.toThrow("cannot open");
});

test("port 0: no port file yet fails, and works once Chrome has written it", async () => {
  const { dir, r } = ownPort(null);
  await expect(seenPort(r.id, deps(r))).rejects.toThrow("cannot open");
  writeFileSync(join(dir, "DevToolsActivePort"), `${cdp.port}\n`);
  expect(await seenPort(r.id, deps(r))).toBe(cdp.port);
});

test("pages: only page targets with plain ids, the first one active", () => {
  expect(pagesOf(PAGES)).toEqual([
    { id: "P1", title: "Inbox", url: "https://mail.example.com/inbox", active: true },
    { id: "P2", title: "Other", url: "https://other.example.com/", active: false },
  ]);
  expect(pagesOf([{ id: "../x", type: "page" }])).toEqual([]);
  expect(pagesOf({})).toEqual([]);
});

test("streams frames and the page title and URL, sends only allowed methods, and detaches on stop", async () => {
  const frames: UpstreamFrame[] = [];
  const states: unknown[] = [];
  const r = rec();
  const up = await openSeenUpstream(r.id, { frame: (f) => frames.push(f), state: (s) => states.push(s), ended: () => {} }, { deps: deps(r), frameMs: 0, listMs: SLOW });
  await until(() => frames.length >= 2);
  expect(frames[0]).toEqual({ data: JPEG, w: 1200, h: 800, seq: null });
  expect(states[0]).toMatchObject({ url: "https://mail.example.com/inbox", tabs: [{ id: "P1", title: "Inbox", active: true }, { id: "P2" }] });
  expect(cdp.paths.slice(0, 3)).toEqual(["/json/version", "/json/list", "/devtools/page/P1"]); // its own address, not the listed one
  expect(up.send([{ type: "input_mouse" }])).toBe(false);
  await up.stop();
  await until(() => cdp.closed());
  expect(cdp.methods).toContain("Page.stopScreencast");
  expect(cdp.methods.every((m) => SEEN_CDP_METHODS.includes(m))).toBe(true);
});

test("a browser with no open page fails without a socket", async () => {
  const r = rec();
  const none: SeenViewDeps = { ...deps(r), fetch: async (u) => (u.endsWith("/json/list") ? Response.json([]) : Response.json({})) };
  await expect(openSeenUpstream(r.id, { frame: () => {}, state: () => {}, ended: () => {} }, { deps: none })).rejects.toThrow("has no open page");
});

type Frame = Record<string, unknown>;
function sock(by: string) {
  const sent: Frame[] = [];
  const data = { deviceId: null, by, keyboard: keyboardIdOf(by), hello: true, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null };
  const ws = { data, readyState: 1, remoteAddress: "127.0.0.1", send: (m: string) => (sent.push(JSON.parse(m)), m.length), getBufferedAmount: () => 0, close: () => {} };
  return { ws: ws as unknown as TermWs, sent, of: (type: string) => sent.filter((f) => f.type === type) };
}

test("through the broker a detected browser is watched live, but control and input are refused", async () => {
  // A stand-in process whose command line carries the fake port, so the real pid check passes; stopped by its pid.
  const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 60000)", "--", `--remote-debugging-port=${cdp.port}`], { stdout: "ignore", stderr: "ignore" });
  stops.push(() => child.kill());
  await until(() => !!processCommandOf(child.pid)?.includes("--remote-debugging-port"));
  const row: PsRow = { pid: child.pid, ppid: 1, uid: 501, ageSec: 1, rssKb: 1, cpu: 0, stat: "S", tty: "??", command: processCommandOf(child.pid)! };
  const sockets: TermWs[] = [];
  const broker = createBroker((ws, f) => void ws.send(JSON.stringify(f)), false, sockets, {
    deps: () => rig.deps, scanMs: 50, reapMs: SLOW, handBackMs: SLOW, terminalInput: () => "loopback", chime: false,
    seen: { scanMs: SLOW, listRows: async () => ({ supported: true, rows: [row] }), startOf: () => null },
  });
  stops.push(() => broker.stop());
  const viewer = sock("loopback");
  sockets.push(viewer.ws);
  await until(() => readSeen().length === 1);
  const id = readSeen()[0]!.id;
  broker.handle(viewer.ws, { type: "bsub", id: "b-seen-99", mode: "thumb" });
  expect(viewer.of("berror")).toMatchObject([{ id: "b-seen-99", status: 404 }]);
  broker.handle(viewer.ws, { type: "bsub", id, mode: "thumb" });
  await until(() => viewer.of("bframe").length > 0 && viewer.of("bstate").some((s) => s.url));
  expect(viewer.of("bstate").at(-1)).toMatchObject({ id, url: "https://mail.example.com/inbox", stream: "live", tabs: [{ title: "Inbox", active: true }, { title: "Other" }] });
  broker.handle(viewer.ws, { type: "binput", id, event: { kind: "click", x: 1, y: 1 } } as never);
  broker.handle(viewer.ws, { type: "bcontrol", id, take: true });
  broker.handle(viewer.ws, { type: "bnav", id, action: "reload" } as never);
  await until(() => viewer.of("berror").length >= 3);
  for (const e of viewer.of("berror").slice(1)) expect(e).toMatchObject({ id, status: 404 });
  broker.handle(viewer.ws, { type: "bunsub", id });
  await broker.settled();
  await until(() => cdp.closed());
  expect(cdp.methods.every((m) => SEEN_CDP_METHODS.includes(m))).toBe(true);
  expect(cdp.methods).toContain("Page.stopScreencast");
});
