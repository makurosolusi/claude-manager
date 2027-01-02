import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import type { HostEvent } from "../src/host/host.types.ts";
import { allowlists } from "../src/server/access.guard.ts";
import type { Ws } from "../src/server/managers.hub.ts";
import { createManagersHub, type ManagersHub, type WsData } from "../src/server/managers.ws.ts";
import { createVoiceRelay } from "../src/server/voice.relay.ts";
import { newTurn, tidy, type Turn } from "../src/server/voice.turns.ts";
import { listenVoice } from "../src/web/lib/voice.browser.ts";
import { fx, LOUD, advance, M, setup, speak, useConversationFakes } from "./conversation.harness.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const TOKEN = "t".repeat(64); // test-only value
const TIMES = { ms: 400, margin: 100 };
/** Longer than any lease. */
const LONG_MS = 700;
const cleanups: (() => void)[] = [];
afterEach(() => { for (const fn of cleanups.splice(0).reverse()) fn(); });

type Clip = { type: "voice"; id: string; text: string; at: number; managerId?: string; turn?: string; seq?: number; end?: true; stop?: true };
const clip = (id: string, turn?: string, seq?: number): Clip => ({ type: "voice", id, text: `text ${id}`, at: 1, managerId: M, ...(turn === undefined ? {} : { turn, seq }) });
const end = (turn: string, seq: number): Clip => ({ ...clip(`${turn}-end`, turn, seq), text: "", end: true });
const STOP: Clip = { type: "voice", id: "stop-1", text: "", at: 1, end: true, stop: true };

// ---- real hub, real sockets, each page a Worker with the real ManagersSocket and ClipPlayer ---------------------------------------
function start(readOnly = false, onPort = 0) {
  let hub!: ManagersHub;
  const host = { push: (_: Clip) => {}, die: () => {} };
  const server = Bun.serve<WsData>({
    port: onPort, hostname: "127.0.0.1",
    fetch: (req, srv) => hub.upgrade(req, srv as unknown as Server<unknown> as never) ?? new Response(null),
    websocket: { open: (ws) => hub.websocket.open!(ws), message: (ws, m) => hub.websocket.message!(ws, m), close: (ws, c, r) => hub.websocket.close!(ws, c, r) },
  });
  const port = server.port!;
  const subscribe = ((_: string, onEvent: (e: HostEvent) => void, o: { onClose?: () => void }) => {
    host.push = (c) => onEvent(c as HostEvent);
    host.die = () => o.onClose?.();
    return () => {};
  }) as never;
  hub = createManagersHub({ readOnly, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", port) }, port,
    { subscribe, resubscribeMs: 20, voice: { times: TIMES } });
  const quit = async () => { hub.stop(); await server.stop(true); };
  cleanups.push(quit);
  return { port, host, quit };
}

type Got = { kind: string; id: string };
/** Clips playing now, over all pages: never more than one. */
let voices = new Set<string>();
let most = 0;
async function page(port: number, clicked = true) {
  const w = new Worker(new URL("./voice.relay.page.ts", import.meta.url).href);
  cleanups.push(() => w.terminate());
  const got: Got[] = [];
  const wake = new Set<() => void>();
  w.onmessage = (e: MessageEvent<Got>) => {
    got.push(e.data);
    if (e.data.kind === "played") most = Math.max(most, voices.add(e.data.id).size);
    if (e.data.kind === "quiet") voices.delete(e.data.id);
    for (const f of [...wake]) f();
  };
  const wait = async (kind: string, id = "", n = 1) => {
    const until = Date.now() + 2500; // under SEQ_WAIT_MS: a clip that had to wait for a missing one fails here
    while (got.filter((x) => x.kind === kind && x.id === id).length < n) {
      if (Date.now() > until) throw new Error(`no ${kind} ${id}; got ${JSON.stringify(got)}`);
      await new Promise<void>((r) => { const f = () => { wake.delete(f); r(); }; wake.add(f); setTimeout(f, 50); });
    }
  };
  const done = new Map<string, number>();
  const cmd = async (name: string, arg = "") => {
    const n = (done.get(name) ?? 0) + 1;
    done.set(name, n);
    w.postMessage({ cmd: name, arg });
    await wait("did", name, n);
  };
  const ids = (kind: string) => got.filter((x) => x.kind === kind).map((x) => x.id);
  await wait("loaded");
  if (clicked) await cmd("click");
  await cmd("open", String(port));
  await wait("up");
  await settle();
  const lose = async () => { const n = ids("down").length; await cmd("drop"); await wait("down", "", n + 1); };
  const back = async () => { const n = ids("up").length; await cmd("back"); await wait("up", "", n + 1); await settle(); };
  const state = async () => { await cmd("state"); return ids("state").at(-1); };
  return { got, wait, cmd, ids, lose, back, state, hear: async (...list: string[]) => { for (const id of list) { await wait("played", id); await cmd("ended"); } } };
}
/** Frames already on their way arrive. */
const settle = () => Bun.sleep(40);
/** An old page: says hello without `page`, and nothing about voice. */
async function oldPage(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/managers/ws`, { headers: { origin: `http://127.0.0.1:${port}` } } as never);
  const got: string[] = [];
  await new Promise<void>((r) => {
    ws.onmessage = (e) => { const f = JSON.parse(String(e.data)); if (f.type === "ready") r(); if (f.type === "voice") got.push(f.stop ? "stop" : f.id); };
    ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token: TOKEN }));
  });
  cleanups.push(() => ws.close());
  return got;
}
/** A server that started long enough ago to give the voice to anyone. */
const fresh = async () => { voices = new Set(); most = 0; const s = start(); await Bun.sleep(TIMES.ms + TIMES.margin); return s; };

describe("the hub, the socket and the clip player", () => {
  test("1. one page plays every sentence in order, also after a lost socket and a host restart", async () => {
    const { port, host } = await fresh();
    const a = await page(port);
    for (const c of [clip("a0", "t1", 0), clip("a1", "t1", 1), end("t1", 2)]) host.push(c);
    await a.hear("a0", "a1");
    await a.cmd("drop");
    await a.wait("down");
    await a.cmd("back");
    await a.wait("up", "", 2);
    host.push(clip("b0", "t2", 0)); // at once: its first report may still be on its way
    await a.hear("b0");
    host.die();
    await Bun.sleep(60);
    host.push(clip("b1", "t2", 1));
    await a.hear("b1");
    expect(a.ids("played")).toEqual(["a0", "a1", "b0", "b1"]);
    expect(a.ids("toast")).toEqual(["a0", "b0"]);
  });

  test("2. three clicked pages: one fetches and plays, the others only show the toast; Esc there stops it", async () => {
    const { port, host } = await fresh();
    const [a, b, c] = [await page(port), await page(port), await page(port)];
    for (const x of [clip("s0", "t", 0), clip("s1", "t", 1), end("t", 2)]) host.push(x);
    await c.wait("played", "s0"); // the newest of equal pages
    await settle();
    for (const p of [a, b]) {
      expect(p.got.filter((x) => ["toast", "fetched", "played"].includes(x.kind))).toEqual([{ kind: "toast", id: "s0" }]);
    }
    await a.cmd("esc");
    await a.wait("host-stop");
    host.push(STOP); // the host's answer
    await c.wait("quiet", "s0");
    await settle();
    expect([c.ids("played"), c.ids("host-stop"), most]).toEqual([["s0"], [], 1]);
    await b.cmd("esc"); // nothing speaks any more
    expect(b.ids("host-stop")).toEqual([]);
    host.push(clip("n0", "next", 0)); // the stop left nothing behind
    await c.wait("played", "n0");
  });

  test("3. a new turn while the reader still reads goes to the same page: never two voices", async () => {
    const { port, host } = await fresh();
    const [a, b] = [await page(port), await page(port)];
    host.push(clip("a0", "A", 0));
    host.push(clip("a1", "A", 1));
    host.push(end("A", 2));
    await b.wait("played", "a0");
    await a.cmd("click"); // now the other page is the one used last
    await settle();
    host.push(clip("b0", "B", 0));
    host.push(end("B", 1));
    await settle();
    await b.hear("a0", "b0"); // the sentence is finished, then the newer turn
    expect([a.ids("fetched"), b.ids("played"), most]).toEqual([[], ["a0", "b0"], 1]);
    await settle();
    host.push(clip("c0", "C", 0)); // free again: the page he uses
    await a.wait("played", "c0");
    expect(b.ids("played")).toEqual(["a0", "b0"]);
  });

  test("5. the reader closes after two of five sentences: the other page reads the rest, none twice in full", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    for (let i = 0; i < 4; i++) host.push(clip(`s${i}`, "t", i));
    await a.hear("s0", "s1");
    await a.wait("played", "s2");
    await a.cmd("close");
    voices.clear(); // a closed page is silent
    host.push(clip("s4", "t", 4));
    host.push(end("t", 5));
    await b.hear("s2", "s3", "s4");
    expect([b.ids("played"), a.ids("heard"), b.ids("toast"), most]).toEqual([["s2", "s3", "s4"], ["s0", "s1"], ["s0"], 1]);
  });

  test("6. a line that is back in time goes on in the same page; one that is not gives the reply away", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    host.push(clip("s0", "t", 0));
    host.push(clip("s1", "t", 1));
    await a.wait("played", "s0");
    await a.cmd("drop");
    await a.wait("down");
    await a.cmd("ended"); // it ends while the line is down
    host.push(clip("s2", "t", 2)); // and this one is announced meanwhile
    await a.cmd("back");
    await a.wait("up", "", 2);
    await a.hear("s1", "s2");
    await Bun.sleep(LONG_MS);
    expect([a.ids("played"), b.ids("fetched")]).toEqual([["s0", "s1", "s2"], []]);

    host.push(clip("s3", "t", 3));
    await a.wait("played", "s3");
    await a.cmd("drop");
    await b.wait("played", "s3"); // after the grace time
    await a.cmd("back");
    await a.wait("quiet", "s3"); // it hears that another page took over
    await settle();
    expect([a.ids("host-stop"), b.ids("quiet")]).toEqual([[], []]);
  });

  test("8. a new page that can play goes before old pages; of old pages alone exactly one gets the clip", async () => {
    const { port, host } = await fresh();
    const [x, y] = [await oldPage(port), await oldPage(port)];
    await settle();
    host.push(clip("o0", "t0", 0));
    host.push(end("t0", 1));
    await settle();
    expect([...x, ...y]).toEqual(["o0", "t0-end"]);
    expect(Math.min(x.length, y.length)).toBe(0);
    const a = await page(port);
    host.push(clip("n0", "t1", 0));
    await a.wait("fetched", "n0"); // it plays once the old page must be done
    await settle();
    expect([a.ids("played"), [...x, ...y]]).toEqual([[], ["o0", "t0-end"]]);
  });

  test("9. one page never clicked holds the clip; a click plays it once", async () => {
    const { port, host } = await fresh();
    const a = await page(port, false);
    host.push(clip("h0"));
    await a.wait("fetched", "h0");
    await settle();
    expect([a.ids("played"), a.ids("toast")]).toEqual([[], ["h0"]]);
    await a.cmd("click");
    await a.hear("h0");
    await settle();
    expect(a.ids("played")).toEqual(["h0"]);
  });

  test("a clip held for a click moves to a page that can play", async () => {
    const { port, host } = await fresh();
    const a = await page(port, false);
    host.push(clip("h0", "t", 0));
    await a.wait("fetched", "h0");
    const b = await page(port);
    await b.wait("played", "h0");
    await a.cmd("click");
    await settle();
    expect([a.ids("played"), a.ids("host-stop")]).toEqual([[], []]);
  });

  test("10. a preview plays in the page that asked, whoever reads the replies", async () => {
    const { port } = await fresh();
    const [a, b] = [await page(port), await page(port)];
    await a.cmd("preview", "p0");
    await a.hear("p0");
    expect(b.got.filter((x) => x.id === "p0")).toEqual([]);
  });

  test("a page switched off is done at once, and a read-only dashboard is given nothing", async () => {
    const { port, host } = await fresh();
    const a = await page(port);
    await a.cmd("off");
    host.push(clip("q0"));
    await a.wait("toast", "q0");
    expect(a.ids("fetched")).toEqual([]);
    const ro = start(true);
    const old = await oldPage(ro.port);
    ro.host.push(clip("q1"));
    await settle();
    expect(old).toEqual([]);
  });
});

describe("the page says what it does", () => {
  test("case 1. paused in A, a click in B: the next reply is read in B, and A keeps its own for later", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    host.push(clip("s0", "t", 0));
    host.push(clip("s1", "t", 1));
    await a.wait("played", "s0");
    await a.cmd("pause");
    await settle();
    await b.cmd("click");
    await settle();
    host.push(clip("n0", "n", 0));
    await b.wait("played", "n0");
    host.push(clip("s2", "t", 2)); // a late sentence of the paused reply waits with it
    host.push(end("t", 3));
    host.push(end("n", 1));
    await settle();
    expect([await a.state(), a.ids("played"), a.ids("host-stop"), b.ids("fetched"), most]).toEqual(["paused", ["s0"], [], ["n0"], 1]);
    await b.cmd("ended");
    await a.cmd("goon");
    await a.wait("played", "s0", 2);
    await a.cmd("ended");
    await a.hear("s1", "s2");
    expect([b.ids("fetched"), most]).toEqual([["n0"], 1]);
  });

  test("case 2. paused in A and still there: the new reply waits, Go on reads on in A, B is silent", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    host.push(clip("s0", "t", 0));
    host.push(end("t", 1));
    await a.wait("played", "s0");
    await b.cmd("click");
    await settle();
    await a.cmd("pause"); // his hand is on A again
    await settle();
    host.push(clip("n0", "n", 0));
    host.push(end("n", 1));
    await settle();
    expect([await a.state(), a.ids("played"), b.ids("fetched")]).toEqual(["paused", ["s0"], []]);
    await a.cmd("goon");
    await a.wait("played", "s0", 2);
    await a.cmd("ended");
    await a.hear("n0");
    expect([b.ids("fetched"), most]).toEqual([[], 1]);
  });

  test("case 3. the line of the reader is down for long: it falls silent first, then B reads, and A stays silent once back", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    for (const c of [clip("s0", "t", 0), clip("s1", "t", 1), end("t", 2)]) host.push(c);
    await a.hear("s0");
    await a.wait("played", "s1");
    await a.lose();
    await a.wait("quiet", "s1");
    expect(b.ids("played")).toEqual([]);
    await b.hear("s1");
    await a.back();
    expect([await a.state(), a.ids("played"), b.ids("played"), most]).toEqual(["idle", ["s0", "s1"], ["s1"], 1]);
  });

  test.each(["alone", "another page switched off", "another page never clicked"])("cases 4 and 5. a long loss, %s: A waits and goes on from the same place", async (who) => {
    const { port, host } = await fresh();
    const b = who === "alone" ? null : await page(port, who === "another page switched off");
    if (who === "another page switched off") await b!.cmd("off");
    const a = await page(port);
    host.push(clip("s0", "t", 0));
    host.push(clip("s1", "t", 1));
    await a.wait("played", "s0");
    await a.lose();
    await a.wait("quiet", "s0");
    await Bun.sleep(LONG_MS);
    expect(await a.state()).toBe("paused");
    host.push(clip("s2", "t", 2)); // announced while nobody hears it
    host.push(end("t", 3));
    await a.back();
    await a.wait("played", "s0", 2);
    await a.cmd("ended");
    await a.hear("s1", "s2");
    // a page never clicked keeps the clips for a click until A is back
    const never = who === "another page never clicked";
    const lent = never ? ["s0", "s1"] : [];
    const bFetched = never ? [...lent, "s2"] : []; // the one it keeps and the ones after it, fetched ahead
    expect([a.ids("heard"), a.ids("fetched"), b?.ids("fetched") ?? [], most]).toEqual([["s0", "s1", "s2"], ["s0", "s1", ...lent, "s2"], bFetched, 1]);
  });

  test("a pause of his own is not lifted by the line that is back", async () => {
    const { port, host } = await fresh();
    const a = await page(port);
    host.push(clip("s0", "t", 0));
    await a.wait("played", "s0");
    await a.cmd("pause");
    await a.lose();
    await Bun.sleep(LONG_MS);
    await a.back();
    expect([await a.state(), a.ids("played")]).toEqual(["paused", ["s0"]]);
    await a.cmd("goon");
    await a.wait("played", "s0", 2);
  });

  test("case 6. a short loss: no pause, no repeat", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    host.push(clip("s0", "t", 0));
    await a.wait("played", "s0");
    await a.lose();
    await Bun.sleep(100);
    await a.back();
    await Bun.sleep(LONG_MS);
    expect([a.ids("quiet"), a.ids("played"), b.ids("fetched")]).toEqual([[], ["s0"], []]);
  });

  test("case 7. Esc in B while the line of A is down: A is silent once back", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    host.push(clip("s0", "t", 0));
    await a.wait("played", "s0");
    await settle();
    await a.lose();
    await b.cmd("esc");
    await b.wait("host-stop");
    host.push(STOP);
    await settle();
    await a.back();
    await a.wait("quiet", "s0");
    await Bun.sleep(LONG_MS);
    expect([await a.state(), a.ids("played"), b.ids("fetched")]).toEqual(["idle", ["s0"], []]);
  });

  test("case 8. Esc in B between two sentences stops the whole reply", async () => {
    const { port, host } = await fresh();
    const [b, a] = [await page(port), await page(port)];
    host.push(clip("s0", "t", 0));
    await a.hear("s0");
    await settle();
    await b.cmd("esc");
    await b.wait("host-stop");
    host.push(STOP);
    host.push(clip("s1", "t", 1)); // was already on its way
    await settle();
    expect([a.ids("played"), b.ids("played")]).toEqual([["s0"], []]);
  });

  test.each(["first", "last"])("case 10. the dashboard restarts while A reads, and A is back %s: A goes on alone", async (when) => {
    const one = await fresh();
    const [b, a] = [await page(one.port), await page(one.port)];
    one.host.push(clip("s0", "t", 0));
    await a.wait("played", "s0");
    await one.quit();
    await a.wait("down");
    await b.wait("down");
    const { host } = start(false, one.port);
    if (when === "last") {
      await b.back();
      await b.cmd("click");
      host.push(clip("s1", "t", 1)); // before the server knows that A reads
      await settle();
      expect([await b.state(), b.ids("fetched")]).toEqual(["idle", []]); // it waits: A may still speak
      await a.back();
    } else {
      await a.back();
      await b.back();
      await b.cmd("click");
      host.push(clip("s1", "t", 1));
    }
    host.push(end("t", 2));
    await b.cmd("state");
    await settle();
    expect(await b.state()).toBe("idle");
    await a.cmd("ended");
    await a.hear("s1");
    await settle();
    expect(a.ids("heard")).toEqual(["s0", "s1"]);
    host.push(clip("n0", "n", 0));
    await b.wait("played", "n0"); // the page used last
    expect(a.ids("fetched")).toEqual(["s0", "s1"]);
  });

  test("case 11. the page used last is switched off: a page never clicked gets the reply and holds it until a click", async () => {
    const { port, host } = await fresh();
    const b = await page(port, false);
    const a = await page(port);
    await a.cmd("off");
    await a.cmd("click");
    await settle();
    host.push(clip("s0", "t", 0));
    await b.wait("fetched", "s0");
    await settle();
    expect([b.ids("played"), a.ids("fetched")]).toEqual([[], []]);
    await b.cmd("click");
    await b.wait("played", "s0");
  });
});

// ---- the relay alone: who is picked, and what is kept -------------------------------------------------------------------------------
type Sent = Record<string, any>;
/** On a made-up clock; it started long ago. */
function relay(tells = false) {
  let t = 1_000_000;
  let jobs: { at: number; fn: () => void }[] = [];
  let watched = false;
  let turned = () => {};
  const viewed = { check: (changed: () => void) => { turned = changed; }, on: () => watched };
  /** This computer's screen is (no longer) watched from another one. */
  const watch = (on = true) => { watched = on; turned(); };
  /** Each time the host was told of the open pages: how many, and how many with voice on. */
  const told: [open: number, on: number][] = [];
  const r = createVoiceRelay({ viewed, ...(tells ? { pages: (n) => void told.push([n.open, n.on]) } : {}), send: (ws, f) => void (ws as unknown as { sent: Sent[] }).sent.push(f), now: () => t,
    later: (fn, ms) => { const j = { at: t + ms, fn }; jobs.push(j); return () => { jobs = jobs.filter((x) => x !== j); }; } });
  cleanups.push(() => r.stop());
  const pass = (ms: number) => {
    const until = t + ms;
    for (;;) {
      const j = jobs.filter((x) => x.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!j) break;
      jobs = jobs.filter((x) => x !== j);
      t = Math.max(t, j.at);
      j.fn();
    }
    t = until;
  };
  pass(20_000);
  const add = (page?: string, can: Partial<Record<"audio" | "visible" | "input" | "talk" | "on" | "paused" | "reading", boolean>> | null = { audio: true }, here = false) => {
    const sent: Sent[] = [];
    const ws = { sent } as unknown as Ws;
    r.join(ws, page, here);
    const say = (c: typeof can) => r.onFrame(ws, { type: "vpage", asks: true, audio: false, visible: true, input: false, talk: false, ...c });
    if (page && can) say(can);
    return { ws, sent, say, end: (id: string) => r.onFrame(ws, { type: "vclip", id, state: "end" }), start: (id: string) => r.onFrame(ws, { type: "vclip", id, state: "start" }),
      ask: (n = 1) => r.onFrame(ws, { type: "vask", n }),
      mine: () => sent.filter((f) => f.type === "voice" && !f.elsewhere).map((f) => f.id), kinds: () => sent.map((f) => f.type),
      /** It says goodbye first, as a page that closes does. */
      close: () => { r.onFrame(ws, { type: "vbye" }); r.leave(ws); }, lost: () => r.leave(ws) };
  };
  return { r, add, pass, watch, told, timers: () => jobs.length };
}

describe("the host hears which pages are open", () => {
  test("1. a page never clicked counts, once it said what it can do; the same again is not told", () => {
    const { add, told } = relay(true);
    const a = add("a", null);
    expect(told).toEqual([]);
    a.say({ audio: false });
    a.say({ audio: true, input: true });
    expect(told).toEqual([[1, 1]]);
  });

  test("2 and 7. hidden for ten minutes it still counts, and the host hears it every minute", () => {
    const { add, pass, told } = relay(true);
    add("a").say({ audio: true, visible: false });
    pass(600_000);
    expect(told).toEqual(Array.from({ length: 11 }, () => [1, 1]));
  });

  test.each(["close", "lost"] as const)("3. the page is gone (%s): told after five seconds, and then nothing more", (how) => {
    const { add, pass, told, timers } = relay(true);
    add("a")[how]();
    pass(4_999);
    expect(told).toEqual([[1, 1]]);
    pass(1);
    expect(told).toEqual([[1, 1], [0, 0]]);
    pass(300_000);
    expect([told.length, timers()]).toEqual([2, 0]);
  });

  test("5. voice switched off: told at once, and the page stays open after its goodbye", () => {
    const { r, add, pass, told } = relay(true);
    const a = add("a");
    a.say({ on: false });
    r.onFrame(a.ws, { type: "vbye" });
    pass(60_000);
    expect(told).toEqual([[1, 1], [1, 0], [1, 0]]);
  });

  test("6. one page off and one on", () => {
    const { add, told } = relay(true);
    add("a", { on: false });
    add("b");
    expect(told).toEqual([[1, 0], [2, 1]]);
  });

  test("11. a page of an earlier build that says nothing counts as open and on", () => {
    const { add, told } = relay(true);
    add();
    expect(told).toEqual([[1, 1]]);
  });

  test.each(["close", "lost"] as const)("12. a page that reloads (%s, back within two seconds) is never told as gone, also over the minute", (how) => {
    const { add, pass, told } = relay(true);
    const a = add("a");
    pass(59_000);
    a[how]();
    pass(2_000);
    add("a2");
    pass(120_000);
    expect(told.length).toBeGreaterThan(2);
    expect(told.every(([open, on]) => open === 1 && on === 1)).toBe(true);
  });

  test("12. a page that closes while another one reloads: each has its own five seconds", () => {
    const { add, pass, told } = relay(true);
    const a = add("a");
    const b = add("b");
    a.close();
    pass(4_000);
    b.close();
    pass(2_000);
    add("b2");
    pass(5_000);
    expect(told).toEqual([[1, 1], [2, 2], [1, 1]]);
  });

  test("stop() says nothing and leaves no timer", () => {
    const { r, add, pass, told, timers } = relay(true);
    const a = add("a");
    add("b");
    a.close();
    r.stop();
    pass(300_000);
    expect([told.length, timers()]).toEqual([2, 0]);
  });
});

describe("a page on a computer whose screen is watched from another one", () => {
  const AUDIO = { audio: true };
  const USED = { audio: true, input: true };
  const signs = (sent: Sent[]) => sent.filter((f) => f.type === "vunheard").map((f) => f.on);

  test("1. a new reply is read by the page elsewhere, whoever had the last input", () => {
    const { r, add, watch } = relay();
    const a = add("a", USED, true);
    const b = add("b");
    watch();
    r.announce(clip("1"));
    expect([a.mine(), b.mine(), signs(a.sent), signs(b.sent)]).toEqual([[], ["1"], [], []]);
  });

  test("2. alone it reads and says he does not hear it, until a better page opens", () => {
    const { r, add, watch } = relay();
    const a = add("a", AUDIO, true);
    watch();
    r.announce(clip("1"));
    expect([a.mine(), signs(a.sent)]).toEqual([["1"], [true]]);
    a.end("1");
    const b = add("b");
    r.announce(clip("2"));
    expect([a.mine(), b.mine(), signs(a.sent), signs(b.sent)]).toEqual([["1"], ["2"], [true, false], []]);
  });

  test("the sign goes when nobody watches any more", () => {
    const { add, watch } = relay();
    const a = add("a", AUDIO, true);
    watch();
    watch(false);
    expect(signs(a.sent)).toEqual([true, false]);
  });

  test("3. a page elsewhere that cannot sound yet only shows it", () => {
    const { r, add, watch } = relay();
    const a = add("a", AUDIO, true);
    const b = add("b", {});
    watch();
    r.announce(clip("1"));
    expect([a.mine(), b.mine(), b.sent.filter((f) => f.elsewhere).map((f) => f.id), signs(a.sent)]).toEqual([["1"], [], ["1"], [true]]);
  });

  test("4. a sentence that has begun is finished there with its reply; the next reply waits and goes elsewhere", () => {
    const { r, add, watch } = relay();
    const a = add("a", USED, true);
    const b = add("b");
    r.announce(clip("r0", "R", 0));
    a.start("r0");
    a.say({ audio: true, reading: true });
    watch();
    r.announce(clip("r1", "R", 1));
    r.announce(end("R", 2));
    r.announce(clip("n0", "N", 0));
    expect([a.mine(), b.mine(), a.kinds().includes("vdrop")]).toEqual([["r0", "r1", "R-end"], [], false]);
    a.end("r0");
    a.end("r1");
    expect(b.mine()).toEqual([]); // its last sentence may still sound
    a.say({ audio: true, reading: false });
    expect([a.mine(), b.mine()]).toEqual([["r0", "r1", "R-end"], ["n0"]]);
  });

  test("5. a reply given and not begun moves, once, from its first clip", () => {
    const { r, add, watch } = relay();
    const a = add("a", USED, true);
    const b = add("b");
    r.announce(clip("r0", "R", 0));
    r.announce(clip("r1", "R", 1));
    watch();
    expect([a.mine(), a.kinds().filter((k) => k === "vdrop"), b.mine()]).toEqual([["r0", "r1"], ["vdrop"], ["r0", "r1"]]);
  });

  test("6. of two pages on that computer one is chosen as before, and the reply stays with it", () => {
    const { r, add, watch } = relay();
    const a = add("a", AUDIO, true);
    const b = add("b", USED, true);
    watch();
    r.announce(clip("1"));
    a.say(USED);
    b.say(AUDIO);
    expect([a.mine(), b.mine(), b.kinds().includes("vdrop"), signs(a.sent), signs(b.sent).at(-1)]).toEqual([[], ["1"], false, signs(a.sent), true]);
  });

  test("10. where he talks it stays first, with no sign", () => {
    const { r, add, watch } = relay();
    const a = add("a", { audio: true, talk: true }, true);
    const b = add("b", USED);
    watch();
    r.announce(clip("1"));
    expect([a.mine(), b.mine(), signs(a.sent)]).toEqual([["1"], [], []]);
  });
});

describe("his stop ends what was announced before it, and nothing newer", () => {
  const at = (c: Clip, when: number): Clip => ({ ...c, at: when });
  const [S, r0, r1] = [at(STOP, 5), at(clip("r0", "R", 0), 6), at(clip("r1", "R", 1), 7)];
  const stops = (sent: Sent[]) => sent.filter((f) => f.stop || f.type === "vdrop").length;

  test.each(["stop-1", "stop-2"])("said again as %s after the only page was reloaded, or twice in a row: the new report goes on", (id) => {
    const { r, add } = relay();
    const a = add("a");
    r.announce(S);
    r.announce({ ...S, id });
    expect(stops(a.sent)).toBe(1);
    r.announce(r0);
    a.close();
    const b = add("b");
    r.announce({ ...S, id });
    r.announce(r1);
    expect([b.mine(), stops(b.sent)]).toEqual([["r0", "r1"], 0]);
  });

  test("while the report is read: it is cut, and what comes late of it stays silent", () => {
    const { r, add } = relay();
    const a = add("a");
    r.announce(r0);
    r.announce(at(STOP, 7));
    r.announce(at(r1, 8));
    expect([a.mine(), stops(a.sent)]).toEqual([["r0", "stop-1"], 1]);
  });

  test.each(["before", "after"])("the dashboard restarted and the stop comes %s the page that reads: it reads on", (when) => {
    const { r, add } = relay();
    if (when === "before") r.announce(S);
    const a = add("a", null);
    if (when === "after") r.announce(S); // it has not said yet what it reads
    r.onFrame(a.ws, { type: "vpage", asks: true, audio: true, visible: true, input: false, talk: false, reading: true, fresh: true, have: [r0], done: [] } as never);
    r.announce({ ...S, id: "stop-2" });
    r.announce(r1);
    expect([a.mine(), stops(a.sent)]).toEqual([["r0", "r1"], 0]);
  });

  test("a page that holds an older and a newer reply drops the older one and gets the newer one again", () => {
    const { r, add } = relay();
    const a = add("a", null);
    r.onFrame(a.ws, { type: "vpage", asks: true, audio: true, visible: true, input: false, talk: false, reading: true, fresh: true, have: [at(clip("q0", "Q", 0), 4), r0], done: [] } as never);
    const had = a.sent.length;
    r.announce(S);
    r.onFrame(a.ws, { type: "vbye" });
    expect(a.sent.slice(had).map((f) => f.id ?? f.type)).toEqual(["vdrop", "r0"]);
  });
});

describe("the relay", () => {
  test("rank: talking, can play, silent, old; then visible, last used, newest", () => {
    const { r, add } = relay();
    const silent = add("silent", {});
    const old = add();
    const plays = add("plays");
    const talks = add("talks", { talk: true, visible: false });
    r.announce(clip("1"));
    expect(talks.mine()).toEqual(["1"]);
    talks.close();
    expect(plays.mine()).toEqual(["1"]);
    plays.close();
    expect(silent.mine()).toEqual(["1"]); // one click there and it is heard; an earlier build only reads when no other page is there
    silent.close();
    expect(old.mine()).toEqual(["1"]);
    const two = relay();
    const hidden = two.add("hidden", { audio: true, visible: false, input: true });
    const used = two.add("used", { audio: true, input: true });
    const newest = two.add("newest");
    two.r.announce(clip("1"));
    expect([hidden.mine(), used.mine(), newest.mine()]).toEqual([[], ["1"], []]);
  });

  test("7. the last reader vanished: the next notice is heard, and one no page was there for waits a minute", () => {
    const { r, add, pass } = relay();
    const a = add("a");
    const b = add("b");
    r.announce(clip("1"));
    expect(b.mine()).toEqual(["1"]);
    b.end("1");
    b.lost();
    r.announce(clip("2"));
    expect(a.mine()).toEqual(["2"]); // at once
    a.close();
    pass(59_000);
    expect(add("c").mine()).toEqual(["2"]);
    const gone = relay();
    gone.r.announce(clip("3"));
    gone.pass(60_001);
    expect(gone.add("d").mine()).toEqual([]);
  });

  test("a page of an earlier build reads: a new page gets the voice once that must be over, and then the old one is stopped", () => {
    const { r, add, pass } = relay();
    const old = add();
    r.announce(clip("o", "o", 0));
    const a = add("a");
    r.announce(clip("n", "n", 0));
    a.ask(1);
    pass(6000);
    expect([old.mine(), a.kinds().includes("vmay")]).toEqual([["o"], false]);
    pass(2000);
    expect([a.sent.at(-1), old.sent.at(-1)]).toEqual([{ type: "vmay", n: 1, ms: 15_000 }, expect.objectContaining({ stop: true })]);
  });

  test("a page of an earlier build began a reply and he clicked a new page: the rest goes there, not to the old one", () => {
    const { r, add, pass } = relay();
    const old = add();
    r.announce(clip("o0", "o", 0));
    const a = add("a");
    r.onFrame(a.ws, { type: "vpage", asks: true, audio: true, visible: true, input: true, talk: false, hand: true });
    r.announce(clip("o1", "o", 1));
    pass(8000);
    expect([old.mine().filter((id) => id !== "moved"), a.mine()]).toEqual([["o0"], ["o1"]]);
  });

  test("11. after a long silence in a turn the page he uses now reads on; nobody drops anything", () => {
    for (const moved of [true, false]) {
      const { r, add, pass } = relay();
      const a = add("a", { audio: true, input: true });
      r.announce(clip("0", "t", 0));
      a.end("0");
      const b = add("b", { audio: true });
      pass(11_000);
      (moved ? b : a).say({ audio: true, input: true });
      r.announce(clip("1", "t", 1));
      const [reads, shows] = moved ? [b, a] : [a, b];
      expect(reads.sent.at(-1)).toEqual({ ...clip("1", "t", 0), turn: expect.stringMatching(/^t~\w{8}$/), again: true, base: 1 });
      expect(shows.sent.at(-1)).toEqual({ ...clip("1", "t", 1), elsewhere: true });
      expect([...a.kinds(), ...b.kinds()]).not.toContain("vdrop");
    }
  });

  test("11. two long turns, both silent for long, are both heard after he changed pages", () => {
    const { r, add, pass } = relay();
    const a = add("a");
    for (const id of ["x", "y"]) { r.announce(clip(id, id, 0)); a.end(id); }
    pass(11_000);
    const b = add("b", { audio: true, input: true });
    r.announce(clip("x1", "x", 1));
    b.end("x1");
    pass(11_000);
    r.announce(clip("y1", "y", 1));
    expect(b.mine()).toEqual(["x1", "y1"]);
  });

  test("a reader whose voice is switched off hands over and is told to drop it; a page with nothing to play is not", () => {
    const { r, add } = relay();
    const b = add("b");
    const a = add("a");
    r.announce(clip("0", "t", 0));
    a.start("0");
    expect(b.sent.at(-1)).toEqual({ type: "vplaying", on: true });
    a.say({ on: false });
    expect(a.kinds()).toContain("vdrop");
    expect(b.sent.filter((f) => f.type === "voice" && !f.elsewhere)).toEqual([{ ...clip("0", "t", 0), turn: expect.stringMatching(/^t~\w{8}$/), again: true }]);
    expect(b.sent.at(-1)).toEqual({ type: "vplaying", on: false });
  });

  test("only the reader reports on a clip, and a wrong shape is ignored", () => {
    const { r, add } = relay();
    const b = add("b");
    const a = add("a");
    r.announce(clip("0", "t", 0));
    b.end("0");
    const wrong = (ws: Ws, f: object) => r.onFrame(ws, f as never);
    wrong(a.ws, { type: "vclip", id: "0", state: "over" });
    wrong(a.ws, { type: "vclip", id: { id: "0" }, state: "end" });
    wrong(a.ws, { type: "vpage", asks: true, audio: "no", visible: true, input: false, talk: false });
    wrong(a.ws, { type: "vask", n: "1" });
    wrong({ sent: [] } as unknown as Ws, { type: "vpage", asks: true, audio: true, visible: true, input: true, talk: true }); // never said hello
    a.close();
    expect(b.mine()).toEqual(["0"]);
  });

  test("case 12. a page that says nothing of it counts as on, not paused, not reading; wrong values too", () => {
    const { r, add } = relay();
    const off = add("off", { audio: true, on: false, input: true });
    const early = add("early", { audio: true });
    early.say({ audio: true, on: "no", paused: 1, reading: {} } as never);
    r.announce(clip("0", "t", 0));
    early.end("0");
    r.announce(end("t", 1));
    r.announce(clip("1"));
    expect([early.mine(), off.mine()]).toEqual([["0", "t-end", "1"], []]);
  });

  test("a page dictates only when it says so with `true`, and that gives it no replies", () => {
    const { r, add } = relay();
    const reads = add("reads", { audio: true, input: true });
    const dictates = add("dictates", null);
    const mic = () => r.page(dictates.ws)!.mic;
    const say = (more: object) => dictates.say({ audio: true, ...more });
    for (const not of [{}, { mic: "yes" }, { mic: 1 }]) {
      say(not);
      expect(mic()).toBe(false);
    }
    say({ mic: true });
    expect(mic()).toBe(true);
    r.announce(clip("0", "t", 0));
    expect([reads.mine(), dictates.mine()]).toEqual([["0"], []]);
    say({});
    expect(mic()).toBe(false);
  });

  test("a terminal's own window says hello and nothing of a voice: it is given no reply, alone or as the newest page, and no outside key finds it", () => {
    const { r, add, pass } = relay();
    const terminal = add("terminal", null);
    r.announce(clip("0", "t", 0));
    pass(1_000);
    const dashboard = add("dashboard", { audio: true });
    const again = add("terminal", null); // a new line of the same window, now the newest
    r.announce(clip("1", "u", 0));
    pass(20_000);
    expect(dashboard.mine()).toContain("1");
    expect([terminal.sent, again.sent, r.page(terminal.ws), r.page(again.ws)]).toEqual([[], [], null, null]);
    expect(r.page(dashboard.ws)).not.toBeNull();
  });

  test("a switched-off page is given nothing; what was said meanwhile waits for one that is on", () => {
    const { r, add } = relay();
    const off = add("off", { on: false });
    r.announce(clip("0", "t", 0));
    expect(off.mine()).toEqual([]);
    expect(add("locked", {}).mine()).toEqual(["0"]);
  });

  test("the paused page closes: its reply and the one that waited are read elsewhere, one after the other", () => {
    const { r, add } = relay();
    const b = add("b");
    const a = add("a", { audio: true, input: true });
    r.announce(clip("0", "t", 0));
    r.announce(end("t", 1));
    a.say({ audio: true, paused: true, reading: true, input: true });
    r.announce(clip("1", "n", 0));
    a.close();
    b.end("0");
    expect(b.mine()).toEqual(["0", "t-end", "1"]);
  });

  test("the paused page is gone for longer than a lease: the other one reads on, and it drops its reply once back", () => {
    const { r, add, pass } = relay();
    const b = add("b");
    const a = add("a", { audio: true, input: true });
    r.announce(clip("0", "t", 0));
    a.say({ audio: true, paused: true, reading: true, input: true });
    a.lost();
    pass(15_000);
    expect(b.mine()).toEqual([]);
    pass(1000);
    expect(b.mine()).toEqual(["0"]);
    expect(add("a", { audio: true, paused: true, reading: true }).kinds()).toContain("vdrop");
  });

  test("the reader is lost: nobody else may speak before its lease must be over", () => {
    const { r, add, pass } = relay();
    const b = add("b");
    const a = add("a");
    r.announce(clip("0", "t", 0));
    a.ask(1);
    expect(a.sent.at(-1)).toEqual({ type: "vmay", n: 1, ms: 15_000 });
    a.lost();
    pass(15_400);
    b.ask(1);
    expect(b.sent.at(-1)).toEqual({ type: "vmay", n: 1, ms: 0 });
    pass(200);
    expect(b.mine()).toEqual(["0"]);
    b.ask(2);
    expect(b.sent.at(-1)).toEqual({ type: "vmay", n: 2, ms: 15_000 });
  });

  test("the other pages hear that the reply goes on until the last clip after its end, or a long silence", () => {
    const { r, add, pass } = relay();
    const b = add("b");
    const a = add("a");
    const told = () => b.sent.filter((f) => f.type === "vplaying").map((f) => f.on);
    r.announce(clip("0", "t", 0));
    a.start("0");
    a.end("0");
    expect(told()).toEqual([false, true]); // between two sentences
    pass(10_001);
    expect(told()).toEqual([false, true, false]);
    r.announce(clip("1", "t", 1));
    a.start("1");
    r.announce(end("t", 2));
    expect(told().at(-1)).toBe(true);
    a.end("1");
    expect(told()).toEqual([false, true, false, true, false]);
  });

  test("no timer outlives stop(), nor starts after it", () => {
    const { r, add, timers } = relay();
    const b = add("b");
    const a = add("a");
    r.announce(clip("0", "t", 0));
    a.start("0");
    a.end("0");
    expect(timers()).toBe(1);
    r.stop();
    r.announce(clip("1", "t", 1));
    a.lost();
    expect([timers(), b.mine()]).toEqual([0, []]);
  });

  test("what waits is bounded by its size: the oldest finished turn goes first, and nothing goes for its number", () => {
    const turn = (key: string, over: boolean, clips: number): Turn => ({ ...newTurn(key, over, 0), kept: Array.from({ length: clips }, (_, i) => clip(`${key}${i}`, key, i)) });
    const turns = new Map([turn("goes-on", false, 400), turn("old", true, 400), turn("new", true, 400), ...Array.from({ length: 40 }, (_, i) => turn(`n${i}`, true, 1))].map((t) => [t.key, t]));
    tidy(turns, () => true);
    expect(turns.size).toBe(43);
    tidy(turns, () => true, 300_000);
    expect([turns.size, turns.has("old"), turns.has("goes-on")]).toEqual([42, false, true]);
  });
});

// ---- a real conversation ------------------------------------------------------------------------------------------------------------
describe("4. a running conversation gets its manager's reply while he looks at another page", () => {
  useConversationFakes();
  test.each(["hearing", "sending", "paused"])("while %s", async (when) => {
    const g = globalThis as Record<string, unknown>;
    const doc = Object.getOwnPropertyDescriptor(g, "document");
    Object.defineProperty(g, "document", { configurable: true, writable: true, value: { visibilityState: "hidden" } });
    cleanups.push(() => { if (doc) Object.defineProperty(g, "document", doc); else delete g.document; });
    const { r, add } = relay();
    const y = add("y", { audio: true, input: true });
    const x = add("x", null);
    const on = new Map<string, (f: unknown) => void>();
    const { c, state } = setup();
    c.start();
    await advance(500);
    cleanups.push(listenVoice({ up: true, on: (type: string, fn: (f: unknown) => void) => { on.set(type, fn); return () => {}; },
      sendVoice: (f: Sent) => {
        r.onFrame(x.ws, f as never);
        const may = f.type === "vask" && x.sent.findLast((s) => s.type === "vmay" && s.n === f.n);
        if (may) queueMicrotask(() => on.get("vmay")!(may));
        return true;
      } } as never, () => {}));
    let open = () => {};
    if (when === "hearing") { fx.level = LOUD; await advance(1000); }
    if (when === "sending") { fx.transcribeGate = new Promise<void>((res) => { open = res; }); await speak(); }
    if (when === "paused") { c.pause(); await advance(500); }
    expect(state()).toBe(when === "sending" ? "transcribing" : (when as never));
    const reply = clip("r0", "t", 0);
    r.announce(reply);
    expect([x.mine(), y.mine()]).toEqual([["r0"], []]);
    on.get("voice")!(reply);
    if (when === "hearing") await speak();
    open();
    await advance(1000);
    const played = fx.sources.at(-1)!;
    expect(played.started).toBe(true);
    played.onended!();
    c.stop();
    x.close(); // it told the server it was done: nobody reads it again
    expect(y.mine()).toEqual([]);
    expect(fx.fetched.filter((u) => u.includes("/clip/"))).toEqual(["/api/voice/clip/r0"]);
  });
});
