import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { HelperError, type HelperEvent, type HelperMethod } from "../src/desktop/desktop.client.ts";
import type { EnableResult } from "../src/desktop/desktop.install.ts";
import type { ActResult, AskChoice, Probe } from "../src/desktop/desktop.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { API_MODULES, isWriteRoute } from "../src/server/api.routes.ts";
import { desktopApiDeps, desktopModule, stopDesktopJobs } from "../src/server/desktop.api.ts";
import { createDesktopBroker } from "../src/server/desktop.broker.ts";
import type { BrokerDeps } from "../src/server/desktop.deps.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// The Desktop routes on a real broker with a fake helper. What the broker decides is tested in desktop.broker.test.ts.

useTempHome();
// test-only values
const TOKEN = "k".repeat(64);
const PORT = 4569;
const BASE = `http://127.0.0.1:${PORT}`;
const SESSION: WriteSession = { token: TOKEN, readOnly: false };
const AGENT = { id: "agent-a", name: "Alpha" };
const PROBE: Probe = { hash: "h", spot: "s", pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", crop: "Y3JvcA==", target: { role: "AXButton", subrole: "", name: "Send", help: "", context: [], secure: false, trash: false } };

let calls: HelperMethod[];
let connects: number;
let resets: string[];
let pictures: boolean;
/** The helper's answer to each method; a function makes it when it is asked. */
let replies: Partial<Record<HelperMethod, unknown>>;
let emit: (e: HelperEvent) => void;
let enabled: boolean;
let supported: boolean;
let enableResult: EnableResult;
let stopped: boolean;
let elsewhere: boolean;
const saved = { ...desktopApiDeps };
const savedError = console.error;

beforeEach(() => {
  calls = [];
  connects = 0;
  resets = [];
  enabled = supported = pictures = true;
  enableResult = { ok: true };
  stopped = elsewhere = false;
  console.error = () => {};
  replies = {
    hello: { version: "1", grants: { ax: true, screen: true } }, grants: { ax: true, screen: true },
    see: { snap: { id: "snap-1", app: "Mail", nodes: [], image: Buffer.from("jpeg").toString("base64") } }, probe: { probe: PROBE },
  };
  const deps: BrokerDeps = {
    now: () => 1_000_000, every: () => () => {}, after: () => () => {}, findApp: async () => ({ similar: [] }), openApp: async () => {}, windows: () => [], isRunning: async () => false, supported: () => supported, supervised: () => true, nameOf: (agent) => agent.name, config: () => ({ enabled, lang: "en" }), version: () => "1",
    async connect(onEvent) {
      connects++;
      emit = onEvent;
      return { call: async <T>(m: HelperMethod, fields?: Record<string, unknown>) => (calls.push(m), (typeof replies[m] === "function" ? replies[m](fields) : (replies[m] ?? {})) as T), close() {} };
    },
    enable: async () => enableResult,
    disable: async () => ((enabled = false), { ok: true }),
    tell() {}, dropPictures: () => void (pictures = false),resetGrant: async (which) => (resets.push(which), true), resetLeft: () => false, oldRowOn: () => false, openPane: async () => {}, audit() {}, note: { write() {}, clear() {} }, second: { warm() {}, ask: async () => null, rest: async () => {} }, asked: { said: () => [], past: () => [], keep() {}, warm() {}, ask: async () => null, rest: async () => {} },
    stopped: { read: () => stopped, write: () => void (stopped = true), clear: () => void (stopped = false) },
    manager: { allowed: () => true, cwdOf: () => "/work/a", hasPolicy: () => true, record() {} },
  };
  desktopApiDeps.broker = createDesktopBroker(deps);
  desktopApiDeps.elsewhere = () => elsewhere;
  desktopApiDeps.itself = async () => false;
});
afterEach(() => {
  Object.assign(desktopApiDeps, saved);
  console.error = savedError;
  setPrivacy(false);
});

interface From { by?: string; headers?: Record<string, string> }
async function post(action: string, body: unknown = {}, from: From = {}) {
  const path = `/api/desktop/${action}`;
  const req = new Request(`${BASE}${path}`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...from.headers }, body: JSON.stringify(body) });
  if (from.by) markActor(req, from.by);
  const res = await desktopModule.write(req, undefined as never, path, SESSION, PORT);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
async function get(path: string, from: From = {}) {
  const req = new Request(`${BASE}${path}`, { headers: { "x-cm-token": TOKEN, ...from.headers } });
  if (from.by) markActor(req, from.by);
  return (await desktopModule.read(undefined as never, new URL(req.url), req, SESSION))!;
}
const agent = async (call: Record<string, unknown>) => (await post("agent", { agent: AGENT, ...call }, { by: "manager:abcdef123456" }));
const send = { verb: "click", snap: "snap-1", at: { ref: 1 } };
async function openQuestion(): Promise<string> {
  await agent({ do: "see", image: false });
  const r = await agent({ do: "act", act: send });
  return r.body.held.id;
}

test("a manager's yes over the agent route: it needs a reason, answers only what closes, and `answer` still refuses an agent", async () => {
  replies.probe = { probe: { ...PROBE, app: "Terminal", bundleId: "com.apple.Terminal", effect: "Quit Terminal", target: { ...PROBE.target, role: "AXTextArea", name: "shell" } } };
  await agent({ do: "see", image: false });
  const quit = { verb: "key", snap: "snap-1", keys: "cmd+q" };
  const { id } = (await agent({ do: "act", act: quit })).body.held;
  for (const why of [undefined, 7, "", "         x", "x".repeat(501)]) expect([why, (await agent({ do: "yes", ask: id, why })).body]).toMatchObject([why, { ok: false, refused: "bad-input" }]);
  for (const ask of [undefined, 7, " "]) expect([ask, (await agent({ do: "yes", ask, why: "the owner asked to close all windows" })).body]).toMatchObject([ask, { ok: false, refused: "bad-input", message: expect.stringContaining("the id of the question") }]);
  expect((await post("answer", { id, yes: true }, { by: "manager:abcdef123456" })).status).toBe(403);
  expect((await agent({ do: "nope" })).body.message).toStartWith("do: expected ");
  expect((await agent({ do: "yes", ask: id, why: "the owner asked to close all windows" })).body).toEqual({ ok: true, answered: "Quit Terminal?" });
  expect((await agent({ do: "act", act: quit })).body.ok).toBe(true);
});

test("the module is registered, and only its known POSTs are writes", () => {
  expect(API_MODULES.some((m) => m.matches("/api/desktop") && m.matches("/api/desktop/seen"))).toBe(true);
  for (const a of ["enable", "disable", "stop", "open", "repair", "answer", "allow", "agent"]) expect(isWriteRoute("POST", `/api/desktop/${a}`)).toBe(true);
  expect(isWriteRoute("GET", "/api/desktop")).toBe(false);
  expect(isWriteRoute("POST", "/api/desktop/other")).toBe(false);
  expect(desktopModule.matches("/api/desktops")).toBe(false);
});

test("a Yes from this Mac is refused with use-card; the card's click lets the action go once", async () => {
  const id = await openQuestion();
  expect(await post("answer", { id, yes: true })).toMatchObject({ status: 403, body: { code: "use-card" } });
  expect((await agent({ do: "wait" })).body.refused).toBe("asking");
  emit({ ev: "card", ask: id, yes: true });
  expect((await agent({ do: "act", act: send })).body).toEqual({ ok: true });
  expect((await agent({ do: "act", act: send })).body.held).toBeDefined();
  expect(calls.filter((m) => m === "act")).toHaveLength(1);
});

test("a paired device elsewhere says Yes; the same id twice, or another one, is 409", async () => {
  const id = await openQuestion();
  elsewhere = true;
  expect(await post("answer", { id: "other", yes: true })).toMatchObject({ status: 409, body: { code: "question-changed" } });
  expect(await post("answer", { id, yes: true })).toMatchObject({ status: 200, body: { state: "working", ask: null, canAnswer: true } });
  expect((await post("answer", { id, yes: true })).status).toBe(409);
});

test("No works from this Mac and for an agent; the action is then denied", async () => {
  const id = await openQuestion();
  // An agent is not told what was refused or until when; the owner's page is.
  expect(await post("answer", { id, yes: false }, { by: "manager:abcdef123456" })).toMatchObject({ status: 200, body: { notDone: null } });
  expect(desktopApiDeps.broker.view().notDone).toEqual({ name: "Send", again: 1_000_000 + 10 * 60_000 });
  expect((await agent({ do: "act", act: send })).body.refused).toBe("denied");
});

test("agents and callers in this process may only ask, stop, turn off and say No", async () => {
  const id = await openQuestion();
  elsewhere = true; // even then
  for (const by of ["manager:abcdef123456", "dashboard"]) {
    for (const [action, body] of [["enable", {}], ["allow", {}], ["open", { which: "ax" }], ["repair", { which: "ax" }], ["answer", { id, yes: true }]] as const) {
      expect((await post(action, body, { by })).status).toBe(403);
    }
  }
  expect(await post("stop", {}, { by: "manager:abcdef123456" })).toMatchObject({ status: 200, body: { state: "stopped" } });
  expect((await post("allow", {}, { by: "manager:abcdef123456" })).status).toBe(403);
  expect(await post("disable", {}, { by: "manager:abcdef123456" })).toMatchObject({ status: 200, body: { state: "off" } });
});

test("who was stopped is told on the owner's page only, never to an agent or in privacy mode", async () => {
  await openQuestion();
  expect(await post("stop", {}, { by: "manager:abcdef123456" })).toMatchObject({ status: 200, body: { halted: null } });
  const read = async (from?: From) => ((await (await get("/api/desktop", from)).json()) as Record<string, unknown>).halted;
  expect(await read()).toEqual({ name: AGENT.name, at: 1_000_000, undone: "Send" });
  expect(await read({ by: "manager:abcdef123456" })).toBeNull();
  setPrivacy(true);
  expect(await read()).toBeNull();
});

test("a write without the page's token or from another site does not count", async () => {
  expect((await post("stop", {}, { headers: { "x-cm-token": "wrong" } })).status).toBe(403);
  expect((await post("stop", {}, { headers: { origin: "https://example.com" } })).status).toBe(403);
  expect(stopped).toBe(false);
});

test("Allow again: a card on this Mac, at once from elsewhere", async () => {
  await agent({ do: "see", image: true });
  await post("stop");
  expect(await post("allow")).toEqual({ status: 202, body: { card: true } });
  expect(stopped).toBe(true);
  elsewhere = true;
  expect(await post("allow")).toMatchObject({ status: 200, body: { state: "ready" } });
  expect(stopped).toBe(false);
});

describe('the choice "nothing"', () => {
  let stored: AskChoice;
  let card: Record<string, unknown> | null;
  const answer = async (yes: boolean, ask = card!.ask as string) => {
    emit({ ev: "card", ask, yes });
    await Promise.resolve();
  };
  const read = async () => (await (await get("/api/desktop")).json()) as Record<string, unknown>;
  beforeEach(() => {
    stored = "risky";
    card = null;
    desktopApiDeps.asks = () => stored;
    desktopApiDeps.choose = async (ask) => void (stored = ask);
    replies.card = (fields: Record<string, unknown>) => ((card = fields), {});
  });

  test("on this Mac: a card, and only a Yes on it stores the choice", async () => {
    expect(await post("choose", { ask: "nothing" })).toEqual({ status: 202, body: { card: true } });
    expect(card).toMatchObject({ kind: "allow", title: "Let agents do everything without asking?", lang: "en" });
    expect(await read()).toMatchObject({ state: "ready", asks: "risky", choosing: true });
    await answer(true);
    expect(stored).toBe("nothing");
    const after = await read();
    expect([after.asks, after.choosing]).toEqual(["nothing", undefined]);
  });

  test("No on the card changes nothing, and a later try works", async () => {
    await post("choose", { ask: "nothing" });
    await answer(false);
    const after = await read();
    expect([after.asks, after.choosing]).toEqual(["risky", undefined]);
    expect((await post("choose", { ask: "nothing" })).status).toBe(202);
    await answer(true);
    expect(stored).toBe("nothing");
  });

  test("a paired device stores it at once, without a card", async () => {
    elsewhere = true;
    expect(await post("choose", { ask: "nothing" })).toMatchObject({ status: 200, body: { asks: "nothing" } });
    expect(card).toBeNull();
  });

  test.each(["risky", "unknown"])("%s while the card is open is stored, closes it, and a late Yes does nothing", async (ask) => {
    await post("choose", { ask: "nothing" });
    const late = card!.ask as string;
    expect(await post("choose", { ask })).toMatchObject({ status: 200, body: { asks: ask } });
    expect(calls.filter((m) => m === "card-close")).toHaveLength(1);
    expect((await read()).choosing).toBeUndefined();
    await answer(true, late);
    expect(stored).toBe(ask as AskChoice);
  });

  test("when it is already so: 200 and no card", async () => {
    stored = "nothing";
    expect(await post("choose", { ask: "nothing" })).toMatchObject({ status: 200, body: { asks: "nothing" } });
    expect(card).toBeNull();
  });

  test("an agent gets 403, and while it is off everybody on this Mac 409", async () => {
    expect((await post("choose", { ask: "nothing" }, { by: "manager:abcdef123456" })).status).toBe(403);
    enabled = false;
    expect(await post("choose", { ask: "nothing" })).toEqual({ status: 409, body: { error: `Turn on ${DESKTOP_NAME} first.`, code: "off" } });
    expect([card, stored]).toEqual([null, "risky"]);
  });

  test("a card that cannot be drawn is an error, nothing changes, and the next try works", async () => {
    replies.card = () => { throw new HelperError("permission", "Accessibility is off"); };
    expect(await post("choose", { ask: "nothing" })).toMatchObject({ status: 500, body: { error: expect.stringContaining("Accessibility is off") } });
    const after = await read();
    expect([after.asks, after.choosing]).toEqual(["risky", undefined]);
    replies.card = () => ({});
    expect((await post("choose", { ask: "nothing" })).status).toBe(202);
  });

  test("a question to the owner, or the card of Allow again, goes first", async () => {
    const refused = { status: 409, body: { error: "Another question is open on this Mac. Answer it first, then choose again.", code: "question-open" } };
    await openQuestion();
    expect(await post("choose", { ask: "nothing" })).toEqual(refused);
    await post("stop");
    await post("allow");
    expect(await post("choose", { ask: "nothing" })).toEqual(refused);
    await answer(true);
    expect([stopped, stored]).toEqual([false, "risky"]);
  });
});

test("turning on: 409 without the service, a plain status on Linux, the installer's reason otherwise", async () => {
  enableResult = { ok: false, why: "no-service", detail: "not a service" };
  expect(await post("enable")).toMatchObject({ status: 409, body: { code: "no-service" } });
  enableResult = { ok: false, why: "sign", detail: "codesign: exit 1" };
  expect(await post("enable")).toMatchObject({ status: 500, body: { error: "codesign: exit 1", code: "sign" } });
  supported = false;
  calls = [];
  expect(await post("enable")).toMatchObject({ status: 200, body: { state: "unsupported" } });
  expect((await get("/api/desktop")).status).toBe(200);
  expect(calls).toEqual([]);
});

test("repair: one that works is not reset and shows as on; a helper that cannot be asked is an error for the page", async () => {
  emit = () => {};
  await get("/api/desktop");
  emit({ ev: "grants", ax: false, screen: true }); // old news
  expect(await post("repair", { which: "ax" })).toMatchObject({ status: 200, body: { grants: { ax: true, screen: true }, lost: null } });
  replies.grants = () => { throw new Error("no answer"); };
  const failed = await post("repair", { which: "ax" });
  expect(failed.status).toBeGreaterThanOrEqual(500);
  expect(failed.body.error).toBeString();
  expect(resets).toEqual([]);
});

test("a command that ended does not get its action done", async () => {
  await agent({ do: "see", image: false });
  let probed = () => {};
  const atProbe = new Promise<void>((done) => (probed = done));
  let answer = (_: unknown) => {};
  replies.probe = () => (probed(), new Promise((done) => (answer = done)));
  let aborted = () => {};
  const ended = new Promise<void>((done) => (aborted = done));
  let told = (_: unknown) => {};
  const answered = new Promise((done) => (told = done));
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(req): Promise<Response> {
      req.signal.addEventListener("abort", () => aborted());
      const res = await desktopModule.write(req, undefined as never, "/api/desktop/agent", SESSION, Number(new URL(req.url).port));
      told(await res.clone().json());
      return res;
    },
  });
  try {
    const command = new AbortController();
    const base = `http://127.0.0.1:${server.port}`;
    const sent = fetch(`${base}/api/desktop/agent`, {
      method: "POST", signal: command.signal, headers: { origin: base, "x-cm-token": TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ agent: AGENT, do: "act", act: send }),
    }).catch(() => null);
    await atProbe;
    command.abort();
    await sent;
    await ended;
    answer({ probe: { ...PROBE, target: { ...PROBE.target, name: "Reload" } } });
    expect(await answered).toMatchObject({ refused: "see-first" });
    expect(calls).not.toContain("act");
  } finally {
    await server.stop(true);
  }
});

test("open and repair check their permission name and need the feature on", async () => {
  expect((await post("open", { which: "camera" })).status).toBe(400);
  expect((await post("open", { which: "ax" })).status).toBe(200);
  expect((await post("repair", {})).status).toBe(400);
  enabled = false;
  expect(await post("open", { which: "ax" })).toMatchObject({ status: 409, body: { error: `${DESKTOP_NAME} is off` } });
});

test("a Stop, then off and on over the page's routes: still stopped while Accessibility is on", async () => {
  await agent({ do: "see", image: true });
  await post("stop");
  expect(pictures).toBe(false);
  await post("disable");
  expect((await get("/api/desktop/seen")).status).toBe(404);
  enabled = true; // what the installer writes
  await post("enable");
  expect((await (await get("/api/desktop")).json()) as unknown).toMatchObject({ state: "stopped" });
  expect(await post("allow")).toEqual({ status: 202, body: { card: true } });
  expect(stopped).toBe(true);
});

test("the last picture: for the page's img, never cached, gone after Stop", async () => {
  expect((await get("/api/desktop/seen")).status).toBe(404);
  expect((await agent({ do: "see", image: false })).body.snap.image).toBeUndefined();
  const img = await get("/api/desktop/seen", { headers: { "sec-fetch-site": "same-origin" } });
  expect([img.status, img.headers.get("content-type"), img.headers.get("cache-control"), await img.text()]).toEqual([200, "image/jpeg", "no-store", "jpeg"]);
  expect((await get("/api/desktop/seen", { by: "manager:abcdef123456" })).status).toBe(403);
  setPrivacy(true);
  expect((await get("/api/desktop/seen")).status).toBe(403);
  setPrivacy(false);
  await post("stop");
  expect((await get("/api/desktop/seen")).status).toBe(404);
});

test("#363 case 8: only a read of the owner's page on this Mac begins a picture of the window worked in behind", async () => {
  replies.front = { front: { pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", windowId: 7 } };
  replies.frame = { data: Buffer.from("window").toString("base64"), w: 1, h: 1 };
  expect((await agent({ do: "see", image: false, behind: "Mail" })).status).toBe(200);
  const page = { headers: { "sec-fetch-site": "same-origin" } };
  const pictures = async (path: string, from?: From) => {
    expect((await get(path, from)).status).toBe(200);
    await Bun.sleep(0);
    return calls.filter((m) => m === "frame").length;
  };
  expect(await pictures("/api/desktop")).toBe(0); // a command, without a browser's header
  expect(await pictures("/api/desktop", { ...page, by: "manager:abcdef123456" })).toBe(0);
  expect(await pictures("/api/desktop/using", page)).toBe(0);
  elsewhere = true;
  expect(await pictures("/api/desktop", page)).toBe(0);
  elsewhere = false;
  setPrivacy(true);
  expect(await pictures("/api/desktop", page)).toBe(0);
  setPrivacy(false);
  expect(await pictures("/api/desktop", page)).toBe(1);
  expect(await (await get("/api/desktop/seen", page)).text()).toBe("window");
});

test("the status needs the token; the question's picture is only for the owner's page, names go in privacy mode", async () => {
  expect((await get("/api/desktop", { headers: { "x-cm-token": "wrong" } })).status).toBe(403);
  await openQuestion();
  const page = (await (await get("/api/desktop")).json()) as Record<string, any>;
  expect(page).toMatchObject({ state: "asking", canAnswer: false, canWatch: false, ask: { name: "Send", crop: "Y3JvcA==" }, user: AGENT });
  expect(((await (await get("/api/desktop", { by: "manager:abcdef123456" })).json()) as Record<string, any>).ask.crop).toBeUndefined();
  setPrivacy(true);
  const hidden = await (await get("/api/desktop")).text();
  expect(hidden).not.toContain("Send");
  expect(hidden).not.toContain("crop");
  expect((await get("/api/desktop/other")).status).toBe(404);
});

test("hand 11: `using` says whether an agent uses the Mac, and never reaches the helper", async () => {
  const using = async (from?: From) => (await get("/api/desktop/using", from)).json();
  enabled = false;
  expect(await using()).toEqual({ working: false });
  enabled = true;
  supported = false;
  expect(await using()).toEqual({ working: false });
  supported = true;
  expect(await using()).toEqual({ working: false });
  expect([connects, calls]).toEqual([0, []]);
  await agent({ do: "see", image: false });
  const before = [...calls];
  expect(await using()).toEqual({ working: true });
  emit({ ev: "owner" });
  expect(await using()).toEqual({ working: true }); // paused, and the agent still has the Mac
  expect(calls).toEqual(before);
  await agent({ do: "release" });
  expect(calls).toEqual([...before, "release"]);
  expect(await using()).toEqual({ working: false });
  expect([connects, calls]).toEqual([1, [...before, "release"]]);
});

test("`using` is a plain GET for the side menu: without a token it says one true or false, the others say nothing", async () => {
  await openQuestion();
  const plain = async (path: string) => (await desktopModule.read(undefined as never, new URL(path, BASE), new Request(`${BASE}${path}`), SESSION))!;
  const using = await plain("/api/desktop/using");
  expect([using.status, await using.json()]).toEqual([200, { working: true }]);
  expect((await plain("/api/desktop")).status).toBe(403);
});

test("`using` is true while a question is open, false after a Stop", async () => {
  await openQuestion();
  expect(await (await get("/api/desktop/using")).json()).toEqual({ working: true });
  await post("stop");
  expect(await (await get("/api/desktop/using")).json()).toEqual({ working: false });
});

test("the text to be typed is only for the owner's page", async () => {
  replies.probe = { probe: { ...PROBE, app: "Terminal", bundleId: "com.apple.Terminal", target: { ...PROBE.target, role: "AXGroup", name: "Canvas" } } };
  await agent({ do: "see", image: false });
  const held = await agent({ do: "act", act: { verb: "type", snap: "snap-1", text: "halo" } });
  expect(held.body.held).toMatchObject({ name: "Canvas" });
  expect(JSON.stringify(held)).not.toContain("halo");
  expect((await (await get("/api/desktop")).json()) as unknown).toMatchObject({ ask: { detail: { kind: "text", text: "halo" } } });
  expect(await (await get("/api/desktop", { by: "manager:abcdef123456" })).text()).not.toContain("halo");
  setPrivacy(true);
  expect(await (await get("/api/desktop")).text()).not.toContain("halo");
});

test("a look at the whole screen or at the Dock reaches the helper", async () => {
  replies.hello = { version: "1", grants: { ax: true, screen: true }, speaks: 2 };
  replies.screen = { displays: [], windows: [], leftOut: 2 };
  replies.place = { on: { at: "dock", pid: 5, windowId: 0 }, front: { pid: 1, app: "Mail", bundleId: "com.apple.mail", title: "Inbox", windowId: 1 } };
  expect((await agent({ do: "look", what: "screen" })).body).toEqual({ ok: true, screen: replies.screen });
  expect((await agent({ do: "look", what: { at: "dock" }, image: false })).body).toEqual({ ok: true, snap: { id: "snap-1", app: "Mail", nodes: [] } });
  expect(calls.filter((c) => ["screen", "place", "see"].includes(c))).toEqual(["screen", "place", "see"]);
});

test("the helper is told to take no picture of the whole screen only when asked so", async () => {
  const sent: unknown[] = [];
  replies.hello = { version: "1", grants: { ax: true, screen: true }, speaks: 2 };
  replies.screen = (fields: unknown) => (sent.push(fields), { displays: [], windows: [], leftOut: 0 });
  await agent({ do: "look", what: "screen" });
  await agent({ do: "look", what: "screen", image: false });
  expect(sent).toEqual([{}, { image: false }]);
  expect((await agent({ do: "look", what: "screen", image: "no" })).body.message).toStartWith("image: expected true or false.");
  expect(sent).toHaveLength(2);
});

test("steps a manager does itself turn its mode on; a worker's, the quick agent's and a host that is down do not", async () => {
  const used: unknown[] = [];
  const quiet: boolean[] = [];
  desktopApiDeps.mode = { use: (...args) => void used.push(args), quiet: () => quiet.shift() ?? false };
  desktopApiDeps.broker = { ...desktopApiDeps.broker, agent: async () => ({ ok: true, run: { id: "r", of: 1, ms: 1, more: false, left: [], snap: { app: "Mail" }, done: [{ line: 1 }] } }) as never };
  const run = async (agentId: string) => {
    expect((await agent({ agent: { id: agentId, name: "x" }, do: "run", steps: [{ line: 1, text: "wait 1s", do: "pause", ms: 1_000 }] })).body.ok).toBe(true);
    await Bun.sleep(0);
  };
  await run("m1");
  desktopApiDeps.itself = async () => { throw new Error("no host"); };
  await run("m1");
  expect(used).toEqual([]);
  desktopApiDeps.itself = async () => true;
  await run("quick-voice");
  expect(used).toEqual([]);
  await run("m1");
  expect(used).toEqual([["m1", "Mail", ["wait 1s"]]]);
  // He ended the mode: before the list was over, or while the host was asked whose it is.
  for (const said of [[true], [false, true]]) {
    quiet.push(...said);
    await run("m1");
    expect([quiet, used.length]).toEqual([[], 1]);
  }
});

test("a job goes to the jobs, not to the broker; while one runs they may refuse the agent's own calls", async () => {
  const seen: unknown[] = [];
  let no: ActResult | null = null, ends = 0;
  const view = { id: "j1", more: true, ms: 1, did: [], unsure: [], left: [] };
  desktopApiDeps.jobs = { call: async (c) => (seen.push(c), { ok: true, job: view }), before: async (c) => (seen.push(c.do), no), end: async () => void ends++ };
  expect((await agent({ do: "job", goal: "x", behind: "Mail" })).body).toEqual({ ok: true, job: view });
  await agent({ do: "job-more", job: "j1" });
  await agent({ do: "job-stop" });
  expect(seen.splice(0)).toEqual([{ agent: AGENT, do: "job", goal: "x", behind: "Mail" }, { agent: AGENT, do: "job-more", job: "j1" }, { agent: AGENT, do: "job-stop" }]);
  expect(calls).toEqual([]);
  no = { ok: false, refused: "busy", message: "your own job" };
  expect((await agent({ do: "see", image: true })).body).toEqual(no);
  expect(calls).toEqual([]);
  no = null;
  expect((await agent({ do: "see", image: true })).body.ok).toBe(true);
  seen.length = 0;
  for (const bad of [{ do: "job" }, { do: "job", goal: " " }, { do: "job", goal: "x".repeat(4_001) }, { do: "job", goal: "x", behind: "/x" }, { do: "job-more", job: 5 }, { do: "job-stop", job: "" }]) expect((await agent(bad)).body.refused).toBe("bad-input");
  expect(seen).toEqual([]);
  await stopDesktopJobs();
  expect(ends).toBe(1);
});

test("malformed agent calls are 200 with bad-input, and never reach the helper", async () => {
  const bad: unknown[] = [
    [], "x", null, {}, { agent: AGENT }, { agent: AGENT, do: "fly" }, { agent: { id: "a" }, do: "wait" }, { agent: { id: "", name: "x" }, do: "wait" },
    { agent: { id: "a".repeat(101), name: "x" }, do: "wait" }, { agent: { id: "a", name: 5 }, do: "wait" }, { agent: AGENT, do: "see" }, { agent: AGENT, do: "act" },
    { agent: AGENT, do: "act", act: { verb: "click", at: { ref: 1 } } }, { agent: AGENT, do: "act", act: { verb: "type", snap: "s", text: "x".repeat(2_001) } },
    ...["", 5, "a/b", "a".repeat(101)].map((behind) => ({ agent: AGENT, do: "run", behind, steps: [{ line: 1, text: "wait 1s", do: "pause", ms: 1_000 }] })),
    ...["", "/x", "-x", 5, null].map((behind) => ({ agent: AGENT, do: "see", image: true, behind })),
    { agent: AGENT, do: "run", behind: "Mail", steps: [{ line: 1, text: "app", do: "app", name: "Mail" }] },
    { agent: AGENT, do: "look", what: "screen", behind: "Mail" }, { agent: AGENT, do: "look", what: { at: "dock" }, image: true, behind: "Mail" }, { agent: AGENT, do: "look", what: { at: "dock" } },
    ...["dock", null, { at: "sky" }, { at: "window" }, { at: "window", title: "" }].map((what) => ({ agent: AGENT, do: "look", what, image: true })),
  ];
  for (const body of bad) {
    const r = await post("agent", body);
    expect([r.status, r.body.ok, r.body.refused]).toEqual([200, false, "bad-input"]);
    expect(r.body.message).toContain("Correct it and run the command again.");
  }
  expect((await agent({ do: "fly" })).body.message).toStartWith("do: expected "); // by this the command knows a dashboard older than itself
  expect((await agent({ do: "see", image: true, behind: "/x" })).body.message).toContain("An app is given by its name: 1 to 100 characters, no / and no - in front.");
  expect(calls).toEqual([]);
});
