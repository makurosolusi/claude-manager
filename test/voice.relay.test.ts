import { afterEach, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import type { HostEvent } from "../src/host/host.types.ts";
import { allowlists } from "../src/server/access.guard.ts";
import type { Ws } from "../src/server/managers.hub.ts";
import { createManagersHub, type ManagersHub, type WsData } from "../src/server/managers.ws.ts";
import { createVoiceRelay } from "../src/server/voice.relay.ts";
import { listenVoice } from "../src/web/lib/voice.browser.ts";
import { fx, LOUD, advance, M, setup, speak, useConversationFakes } from "./conversation.harness.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const TOKEN = "t".repeat(64); // test-only value
const GRACE_MS = 400;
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
    { subscribe, resubscribeMs: 20, voice: { graceMs: GRACE_MS } });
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
const fresh = () => { voices = new Set(); most = 0; return start(); };

describe("the hub, the socket and the clip player", () => {
  test("1. one page plays every sentence in order, also after a lost socket and a host restart", async () => {
    const { port, host } = fresh();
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
    const { port, host } = fresh();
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
    const { port, host } = fresh();
    const [a, b] = [await page(port), await page(port)];
    host.push(clip("a0", "A", 0));
    host.push(clip("a1", "A", 1));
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
    const { port, host } = fresh();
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
    const { port, host } = fresh();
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
    await Bun.sleep(GRACE_MS + 100);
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
    const { port, host } = fresh();
    const [x, y] = [await oldPage(port), await oldPage(port)];
    await settle();
    host.push(clip("o0", "t0", 0));
    host.push(end("t0", 1));
    await settle();
    expect([...x, ...y]).toEqual(["o0", "t0-end"]);
    expect(Math.min(x.length, y.length)).toBe(0);
    const a = await page(port);
    host.push(clip("n0", "t1", 0));
    await a.wait("played", "n0");
    expect([...x, ...y].filter((id) => id !== "stop")).toHaveLength(2);
  });

  test("9. one page never clicked holds the clip; a click plays it once", async () => {
    const { port, host } = fresh();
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
    const { port, host } = fresh();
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
    const { port } = fresh();
    const [a, b] = [await page(port), await page(port)];
    await a.cmd("preview", "p0");
    await a.hear("p0");
    expect(b.got.filter((x) => x.id === "p0")).toEqual([]);
  });

  test("a page switched off is done at once, and a read-only dashboard is given nothing", async () => {
    const { port, host } = fresh();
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

/** Longer than both limits for a lost line. */
const LONG_MS = GRACE_MS + 200;

describe("the page says what it does", () => {
  test("case 1. paused in A, a click in B: the next reply is read in B, and A is silent and no longer paused", async () => {
    const { port, host } = fresh();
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
    host.push(clip("s2", "t", 2)); // a late sentence of the paused reply goes nowhere
    await settle();
    expect([await a.state(), a.ids("played"), a.ids("host-stop"), b.ids("fetched"), most]).toEqual(["idle", ["s0"], [], ["n0"], 1]);
  });

  test("case 2. paused in A and still there: the new reply waits, Go on reads on in A, B is silent", async () => {
    const { port, host } = fresh();
    const [b, a] = [await page(port), await page(port)];
    host.push(clip("s0", "t", 0));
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
    const { port, host } = fresh();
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
    const { port, host } = fresh();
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
    expect([a.ids("heard"), a.ids("fetched"), b?.ids("fetched") ?? [], most]).toEqual([["s0", "s1", "s2"], ["s0", "s1", "s2"], [], 1]);
  });

  test("a pause of his own is not lifted by the line that is back", async () => {
    const { port, host } = fresh();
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
    const { port, host } = fresh();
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
    const { port, host } = fresh();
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
    const { port, host } = fresh();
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

  test("case 9. an old page reads, a new page gets its first click: the next reply stops the old page", async () => {
    const { port, host } = fresh();
    const old = await oldPage(port);
    const a = await page(port, false);
    host.push(clip("o0", "o", 0));
    await settle();
    await a.cmd("click");
    await settle();
    expect(old).toEqual(["o0"]);
    host.push(clip("n0", "n", 0));
    await a.wait("played", "n0");
    expect(old).toEqual(["o0", "stop"]);
  });

  test.each(["first", "last"])("case 10. the dashboard restarts while A reads, and A is back %s: A goes on alone", async (when) => {
    const one = fresh();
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
      expect(await b.state()).toBe("speaking"); // B has it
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
    const { port, host } = fresh();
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
function relay(o: { holdMs?: number; now?: () => number } = {}) {
  let t = 1_000_000;
  const open: Ws[] = [];
  const r = createVoiceRelay({ send: (ws, f) => void (ws as unknown as { sent: Sent[] }).sent.push(f), tabs: () => open, now: () => t, graceMs: 20, ...o });
  cleanups.push(() => r.stop());
  const add = (page?: string, can: Partial<Record<"audio" | "visible" | "input" | "talk" | "on" | "paused" | "reading", boolean>> | null = { audio: true }) => {
    const sent: Sent[] = [];
    const ws = { sent } as unknown as Ws;
    open.push(ws);
    r.join(ws, page);
    const say = (c: typeof can) => r.onPage(ws, { audio: false, visible: true, input: false, talk: false, ...c });
    if (page && can) say(can);
    return { ws, sent, say, end: (id: string) => r.onClip(ws, id, "end"), start: (id: string) => r.onClip(ws, id, "start"),
      mine: () => sent.filter((f) => f.type === "voice" && !f.elsewhere).map((f) => f.id), kinds: () => sent.map((f) => f.type),
      leave: (code: number) => { open.splice(open.indexOf(ws), 1); r.leave(ws, code); } };
  };
  return { r, add, pass: (ms: number) => { t += ms; } };
}

describe("the relay", () => {
  test("rank: talking, can play, old, silent; then visible, last used, newest", () => {
    const { r, add } = relay();
    const silent = add("silent", {});
    const old = add();
    const plays = add("plays");
    const talks = add("talks", { talk: true, visible: false });
    r.announce(clip("1"));
    expect(talks.mine()).toEqual(["1"]);
    talks.leave(1001);
    expect(plays.mine()).toEqual(["1"]);
    plays.leave(1001);
    expect(old.mine()).toEqual(["1"]);
    expect(silent.mine()).toEqual([]);
    const two = relay();
    const hidden = two.add("hidden", { audio: true, visible: false, input: true });
    const used = two.add("used", { audio: true, input: true });
    const newest = two.add("newest");
    two.r.announce(clip("1"));
    expect([hidden.mine(), used.mine(), newest.mine()]).toEqual([[], ["1"], []]);
  });

  test("7. the last reader vanished: the next notice is heard, and one no page was there for waits 10 s", () => {
    const { r, add, pass } = relay();
    const a = add("a");
    const b = add("b");
    r.announce(clip("1"));
    expect(b.mine()).toEqual(["1"]);
    b.end("1");
    b.leave(1006);
    r.announce(clip("2"));
    expect(a.mine()).toEqual(["2"]); // no timer
    a.leave(1001);
    pass(9000);
    expect(add("c").mine()).toEqual(["2"]);
    const gone = relay();
    gone.r.announce(clip("3"));
    gone.pass(10_001);
    expect(gone.add("d").mine()).toEqual([]);
  });

  test("11. after a long silence in a turn the page he uses now reads on; the same page sees no difference", () => {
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
      expect(reads.sent.at(-1)).toEqual(moved ? { ...clip("1", "t~1", 0), again: true } : clip("1", "t", 1));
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

  test("a reader that can no longer play hands over and is told to drop it; a page with nothing to play is not", () => {
    const { r, add } = relay();
    const b = add("b");
    const a = add("a");
    r.announce(clip("0", "t", 0));
    a.start("0");
    expect(b.sent.at(-1)).toEqual({ type: "vplaying", on: true });
    a.say({ audio: false });
    expect(a.kinds()).toContain("vdrop");
    expect(b.sent.filter((f) => f.type === "voice" && !f.elsewhere)).toEqual([{ ...clip("0", "t~1", 0), again: true }]);
    expect(b.sent.at(-1)).toEqual({ type: "vplaying", on: false });
  });

  test("only the reader reports on a clip, and a wrong shape is ignored", () => {
    const { r, add } = relay();
    const b = add("b");
    const a = add("a");
    r.announce(clip("0", "t", 0));
    b.end("0");
    r.onClip(a.ws, "0", "over");
    r.onClip(a.ws, { id: "0" }, "end");
    r.onPage(a.ws, { audio: "no", visible: true, input: false, talk: false });
    r.onPage({ sent: [] } as unknown as Ws, { audio: true, visible: true, input: true, talk: true }); // never said hello
    a.leave(1001);
    expect(b.mine()).toEqual(["0"]);
  });

  test("case 12. a page of an earlier build counts as on, not paused, not reading; wrong values too", () => {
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

  test("a switched-off page gets the clips only when it is the only one, and gives them up", () => {
    const { r, add } = relay();
    const off = add("off", { on: false });
    r.announce(clip("0", "t", 0));
    expect(off.mine()).toEqual(["0"]);
    const locked = add("locked", {});
    expect([off.kinds().includes("vdrop"), locked.mine()]).toEqual([true, ["0"]]);
  });

  test("a turn announced while the paused page is only closed is read on elsewhere: nothing disappears", () => {
    const { r, add } = relay();
    const b = add("b");
    const a = add("a", { audio: true, input: true });
    r.announce(clip("0", "t", 0));
    a.say({ audio: true, paused: true, reading: true, input: true });
    r.announce(clip("1", "n", 0));
    a.leave(1001);
    expect(b.mine()).toEqual(["0", "1"]);
  });

  test("the paused page is gone for longer than the limit: its reply stays its own, the next one is read by a page that can", async () => {
    const { r, add } = relay();
    const b = add("b");
    const a = add("a", { audio: true, input: true });
    r.announce(clip("0", "t", 0));
    a.say({ audio: true, paused: true, reading: true, input: true });
    a.leave(1006);
    await Bun.sleep(40);
    expect(b.mine()).toEqual([]);
    r.announce(clip("1", "n", 0));
    expect(b.mine()).toEqual(["1"]);
    const back = add("a", { audio: true, paused: true, reading: true });
    expect(back.sent.map((f) => f.type)).toEqual(["vdrop", "vplaying"]);
  });

  test("a reply kept for a lost page goes to another one as soon as that one can play", async () => {
    const { r, add } = relay();
    const b = add("b", {});
    const a = add("a");
    r.announce(clip("0", "t", 0));
    a.leave(1006);
    await Bun.sleep(40);
    expect(b.mine()).toEqual([]);
    b.say({ audio: true, input: true });
    expect(b.mine()).toEqual(["0"]);
  });

  test("the other pages hear that the reply goes on until the last clip after its end, or a long silence", async () => {
    const { r, add } = relay({ holdMs: 60, now: Date.now });
    const b = add("b");
    const a = add("a");
    const told = () => b.sent.filter((f) => f.type === "vplaying").map((f) => f.on);
    r.announce(clip("0", "t", 0));
    a.start("0");
    a.end("0");
    expect(told()).toEqual([false, true]); // between two sentences
    await Bun.sleep(120);
    expect(told()).toEqual([false, true, false]);
    r.announce(clip("1", "t", 1));
    a.start("1");
    r.announce(end("t", 2));
    expect(told().at(-1)).toBe(true);
    a.end("1");
    expect(told()).toEqual([false, true, false, true, false]);
  });

  test("no timer outlives stop(), nor starts after it", async () => {
    const { r, add } = relay({ holdMs: 30, now: Date.now });
    const b = add("b");
    const a = add("a");
    r.announce(clip("0", "t", 0));
    a.start("0");
    a.end("0");
    r.stop();
    r.announce(clip("1", "t", 1));
    a.leave(1006);
    const n = b.sent.length;
    await Bun.sleep(80);
    expect([b.sent.length, b.mine()]).toEqual([n, []]);
  });

  test("what is kept stays bounded", () => {
    const { r, add } = relay();
    const a = add("a");
    for (let i = 0; i < 200; i++) r.announce(clip(`s${i}`, "t", i));
    for (let i = 0; i < 100; i++) r.announce(clip(`n${i}`));
    a.leave(1001);
    expect(add("b").mine()).toHaveLength(32);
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
      sendVoice: (f: Sent) => { if (f.type === "vpage") r.onPage(x.ws, f); else r.onClip(x.ws, f.id, f.state); return true; } } as never, () => {}));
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
    x.leave(1001); // it told the server it was done: nobody reads it again
    expect(y.mine()).toEqual([]);
    expect(fx.fetched.filter((u) => u.includes("/clip/"))).toEqual(["/api/voice/clip/r0"]);
  });
});
