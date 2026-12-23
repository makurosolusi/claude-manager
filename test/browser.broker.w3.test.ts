import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RunResult, Runner } from "../src/browser/browser.runner.ts";
import { readSession } from "../src/browser/browser.registry.ts";
import { closeById, openSession } from "../src/browser/browser.session.ts";
import { createBroker, type BrokerOptions } from "../src/server/browser.broker.ts";
import type { CdpEvents } from "../src/server/browser.cdp.ts";
import { AGENT_VIEWPORT } from "../src/server/browser.ops.ts";
import { keyboardIdOf, type TermWs } from "../src/server/managers.term.ts";
import { start as startPage, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";
import { until } from "./managers.term.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Wave 3 in the broker, over the fake agent-browser with the page ops' CLI calls and the CDP watcher stubbed: every
// op goes through the binput gate, popups are followed into bstate, dialogs reach only sockets with input rights,
// bclip only its requester, and the watcher runs only while the owner holds the page.

useTempHome();
let rig: Rig;
let site: PageServer;
const stops: (() => void)[] = [];
beforeEach(async () => {
  rig = makeRig();
  site = await startPage();
});
afterEach(async () => {
  for (const fn of stops.splice(0).reverse()) await fn(); // waits for the broker's `stream disable` calls
  await site.stop();
  rig.stop();
});

const SLOW = 60_000; // test-only: timers that must not fire during a test
const OPS = ["eval", "batch", "set"]; // test-only: the verbs the stub answers itself
type Frame = Record<string, unknown>;

/** A socket the broker writes to directly; `by` "loopback" has input rights, a device id has none. */
function sock(by: string) {
  const sent: Frame[] = [];
  const data = { deviceId: null, by, keyboard: keyboardIdOf(by), hello: true, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null };
  const ws = { data, readyState: 1, remoteAddress: "127.0.0.1", send: (m: string) => (sent.push(JSON.parse(m)), m.length), getBufferedAmount: () => 0, close: () => {} };
  return { ws: ws as unknown as TermWs, sent, of: (type: string) => sent.filter((f) => f.type === type) };
}

/** `cdpFails`: how many cdpUrlOf calls fail before one works (Infinity: all). */
function setup(readOnly = false, over: BrokerOptions = {}, cdpFails = 0) {
  const calls: string[][] = [];
  const watchers: { id: string; on: CdpEvents; closed: boolean }[] = [];
  const popups: string[][] = [];
  const tabs: unknown[][] = [];
  const cdp = { calls: 0 };
  const run: Runner = async (argv, stdin) => {
    if (!OPS.includes(argv[2]!)) return rig.fake.run(argv);
    calls.push(stdin === undefined ? argv.slice(2) : [...argv.slice(2), ...JSON.parse(stdin)[0]]);
    const out = argv[2] === "eval" ? JSON.stringify({ success: true, data: { origin: site.url, result: "picked" }, error: null }) : "";
    return { code: 0, out, err: "" } as RunResult;
  };
  const sockets: TermWs[] = [];
  const broker = createBroker((ws, f) => void ws.send(JSON.stringify(f)), readOnly, sockets, {
    deps: () => ({ ...rig.deps, run }),
    scanMs: 50,
    reapMs: SLOW,
    handBackMs: SLOW,
    resizeMs: 20,
    terminalInput: () => "loopback",
    owner: {
      cdpUrlOf: async (_r, id) => {
        if (++cdp.calls <= cdpFails) throw new Error(`agent-browser get cdp-url for ${id} failed`);
        return `ws://127.0.0.1:9/devtools/browser/${id}`;
      },
      watchCdp: (id, _url, on) => {
        const w = { id, on, closed: false };
        watchers.push(w);
        return { close: () => void (w.closed = true) };
      },
      followPopup: async (_r, id, targetId) => (popups.push([id, targetId]), "t2"),
      tabAction: async (_r, id, action, tab) => (tabs.push([id, action, tab]), { ok: true }),
    },
    ...over,
  });
  stops.push(() => (broker.stop(), broker.settled()));
  const add = (by: string) => {
    const s = sock(by);
    sockets.push(s.ws);
    return s;
  };
  return { broker, calls, watchers, popups, tabs, add, cdp };
}
type Setup = ReturnType<typeof setup>;

const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
const opFrames = (id: string) => [
  { type: "btab", id, action: "new" },
  { type: "bcopy", id },
  { type: "bdialog", id, accept: true },
  { type: "bresize", id, w: 800, h: 600 },
];

/** A session the holder watches on stage and has taken over, with its CDP watcher running. */
async function owned(t: Setup) {
  const s = await open();
  const holder = t.add("loopback");
  t.broker.handle(holder.ws, { type: "bsub", id: s.id, mode: "stage" });
  await until(() => holder.of("bstate").length > 0);
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner" && t.watchers.length === 1);
  return { s, holder };
}

test("each wave 3 frame is refused by the gate: agent in control, a device without rights, a read-only dashboard", async () => {
  const s = await open();
  const t = setup();
  const me = t.add("loopback");
  for (const f of opFrames(s.id)) t.broker.handle(me.ws, f as never);
  await until(() => me.of("bopres").length === 4);
  expect(me.of("bopres").map((f) => [f.op, f.ok, f.error])).toEqual(["tab", "copy", "dialog", "resize"].map((op) => [op, false, `the agent has control of ${s.id}; take over first`]));

  t.broker.handle(me.ws, { type: "bcontrol", id: s.id, take: true });
  await until(() => readSession(s.id)?.control === "owner");
  const dev = t.add("dev-1");
  for (const f of opFrames(s.id)) t.broker.handle(dev.ws, f as never);
  await until(() => dev.of("bopres").length === 4);
  expect(dev.of("bopres").every((f) => f.ok === false && /paired devices/.test(String(f.error)))).toBe(true);

  const ro = setup(true);
  const viewer = ro.add("loopback");
  for (const f of opFrames(s.id)) ro.broker.handle(viewer.ws, f as never);
  await until(() => viewer.of("bopres").length === 4);
  expect(viewer.of("bopres").every((f) => f.ok === false && /read-only/.test(String(f.error)))).toBe(true);
  await Bun.sleep(60); // past the resize debounce
  expect([...t.calls, ...ro.calls, ...t.tabs, ...ro.tabs]).toEqual([]);
  expect(ro.watchers).toEqual([]); // a read-only dashboard never follows the page
});

test("a popup is followed and every viewer gets bstate with the new tab active", async () => {
  const t = setup();
  const { s, holder } = await owned(t);
  const dev = t.add("dev-1");
  t.broker.handle(dev.ws, { type: "bsub", id: s.id, mode: "thumb" });
  await until(() => dev.of("bstate").length > 0);
  t.watchers[0]!.on.popup("TARGET-2", "TARGET-1");
  const active = (f: Frame) => (f.tabs as { id: string; active: boolean }[]).some((x) => x.id === "t2" && x.active);
  await until(() => holder.of("bstate").some(active) && dev.of("bstate").some(active));
  expect(t.popups).toEqual([[s.id, "TARGET-2"]]);
});

test("a dialog reaches only viewers with input rights, its close too; alerts are not relayed; the answer runs dialog accept", async () => {
  const t = setup();
  const { s, holder } = await owned(t);
  const dev = t.add("dev-1");
  t.broker.handle(dev.ws, { type: "bsub", id: s.id, mode: "thumb" });
  await until(() => dev.of("bstate").length > 0);
  const on = t.watchers[0]!.on;
  on.dialog({ kind: "alert", message: "hi" });
  on.dialog({ kind: "prompt", message: "name?", defaultPrompt: "def" });
  await until(() => holder.of("bdialog").length === 1);
  expect(holder.of("bdialog")).toEqual([{ type: "bdialog", id: s.id, kind: "prompt", message: "name?", prompt: "def" }]);
  const late = t.add("loopback"); // joins while the dialog is open: it is replayed
  t.broker.handle(late.ws, { type: "bsub", id: s.id, mode: "thumb" });
  await until(() => late.of("bdialog").length === 1);
  t.broker.handle(holder.ws, { type: "bdialog", id: s.id, accept: true, text: "Budi" });
  await until(() => holder.of("bopres").length === 1);
  expect(holder.of("bopres")[0]).toEqual({ type: "bopres", id: s.id, op: "dialog", ok: true });
  expect(t.calls).toEqual([["batch", "--bail", "dialog", "accept", "Budi"]]);
  on.dialogClosed();
  await until(() => holder.of("bdialog").length === 2);
  expect(holder.of("bdialog")[1]).toEqual({ type: "bdialog", id: s.id, closed: true });
  expect(dev.of("bdialog")).toEqual([]);
});

test("bclip goes only to the socket that asked; btab reaches tabAction", async () => {
  const t = setup();
  const { s, holder } = await owned(t);
  const other = t.add("loopback");
  t.broker.handle(other.ws, { type: "bsub", id: s.id, mode: "thumb" });
  await until(() => other.of("bstate").length > 0);
  t.broker.handle(holder.ws, { type: "bcopy", id: s.id });
  await until(() => holder.of("bopres").length === 1);
  expect(holder.of("bclip")).toEqual([{ type: "bclip", id: s.id, text: "picked" }]);
  expect(holder.of("bopres")[0]).toMatchObject({ op: "copy", ok: true });
  expect(other.of("bclip")).toEqual([]);
  t.broker.handle(other.ws, { type: "btab", id: s.id, action: "switch", tab: "t1" });
  await until(() => other.of("bopres").length === 1);
  expect(t.tabs).toEqual([[s.id, "switch", "t1"]]);
});

test("hand-back stops the watcher, closes an open dialog and restores the launch size; take-over starts it again", async () => {
  const t = setup();
  const { s, holder } = await owned(t);
  t.broker.handle(holder.ws, { type: "bresize", id: s.id, w: 900, h: 700 });
  await until(() => holder.of("bopres").length === 1);
  t.watchers[0]!.on.dialog({ kind: "confirm", message: "ok?" });
  await until(() => holder.of("bdialog").length === 1);
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: false });
  await until(() => t.watchers[0]!.closed && t.calls.length === 2);
  expect(t.calls).toEqual([["set", "viewport", "900", "700"], ["set", "viewport", String(AGENT_VIEWPORT.w), String(AGENT_VIEWPORT.h)]]);
  expect(holder.of("bdialog")[1]).toEqual({ type: "bdialog", id: s.id, closed: true });
  t.watchers[0]!.on.popup("TARGET-3", "TARGET-1"); // a late event of the stopped watcher is ignored
  await Bun.sleep(60);
  expect(t.popups).toEqual([]);
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: true });
  await until(() => t.watchers.length === 2 && !t.watchers[1]!.closed);
});

test("the watcher stops when the session ends, with nothing restored", async () => {
  const t = setup();
  const { s, holder } = await owned(t);
  t.broker.handle(holder.ws, { type: "bresize", id: s.id, w: 900, h: 700 });
  await until(() => holder.of("bopres").length === 1);
  await closeById(s.id, caller(), rig.deps);
  await until(() => t.watchers[0]!.closed);
  await Bun.sleep(60);
  expect(t.calls).toEqual([["set", "viewport", "900", "700"]]);
});

const RETRY = { watchRetryMs: 20 }; // test-only: fast backoff

test("a failed cdp-url lookup is retried with backoff until the watcher runs", async () => {
  const t = setup(false, RETRY, 2);
  const s = await open();
  const holder = t.add("loopback");
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: true });
  await until(() => t.watchers.length === 1);
  expect(t.cdp.calls).toBe(3);
});

test("retries stop on hand-back", async () => {
  const t = setup(false, RETRY, Infinity);
  const s = await open();
  const holder = t.add("loopback");
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: true });
  await until(() => t.cdp.calls >= 2);
  t.broker.handle(holder.ws, { type: "bcontrol", id: s.id, take: false });
  await until(() => readSession(s.id)?.control === "agent");
  await Bun.sleep(100); // let a timer that was already set run out
  const seen = t.cdp.calls;
  await Bun.sleep(400); // test-only: several backoff steps
  expect(t.cdp.calls).toBe(seen);
  expect(t.watchers).toEqual([]);
});

test("a watcher that drops keeps the open dialog, reconnects, and the owner's answer closes it", async () => {
  const t = setup(false, RETRY);
  const { s, holder } = await owned(t);
  t.watchers[0]!.on.dialog({ kind: "confirm", message: "ok?" });
  await until(() => holder.of("bdialog").length === 1);
  t.watchers[0]!.on.error(new Error("cdp watcher: the connection closed"));
  await until(() => t.watchers.length === 2);
  expect(t.watchers[0]!.closed).toBe(true);
  expect(holder.of("bdialog")).toHaveLength(1); // no close: the page still waits
  const late = t.add("loopback");
  t.broker.handle(late.ws, { type: "bsub", id: s.id, mode: "thumb" });
  await until(() => late.of("bdialog").length === 1);
  t.watchers[0]!.on.dialogClosed(); // the old watcher's events are ignored
  t.broker.handle(holder.ws, { type: "bdialog", id: s.id, accept: false });
  await until(() => holder.of("bdialog").length === 2);
  expect(holder.of("bdialog")[1]).toEqual({ type: "bdialog", id: s.id, closed: true });
  expect(t.calls).toEqual([["batch", "--bail", "dialog", "dismiss"]]);
});
