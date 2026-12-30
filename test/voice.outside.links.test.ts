import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { Server, Socket } from "bun";
import { HostDownError, type StreamOptions } from "../src/host/host.client.ts";
import type { TunnelState, TunnelView } from "../src/nodes/nodes.view.types.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import type { KeysEvent, KeySign } from "../src/server/keys.types.ts";
import type { TermWs as Ws } from "../src/server/managers.term.ts";
import { createManagersHub, type HubOptions, type ManagersHub, type WsData } from "../src/server/managers.ws.ts";
import { createLinked } from "../src/server/voice.outside.linked.ts";
import { browserIn, computerIn, createLinks, type LinksDeps, type LinkSocket } from "../src/server/voice.outside.links.ts";
import { createOutside, type PageFacts } from "../src/server/voice.outside.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;
const TUNNEL = 6001;
const TOKEN = "t".repeat(64); // test-only
type Frame = Record<string, unknown>;
type State = "on" | "paused" | "off" | "blocked" | "none";
interface FakePage { ws: Ws; got: Frame[]; facts: PageFacts }

const tunnel = (state: TunnelState = "connected", localPort = TUNNEL): TunnelView => ({ name: "office", localPort, remotePort: PORT, state, reason: null, nextRetryAt: null, outageSince: null, latencyMs: 1 });
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const downs = (p: FakePage) => p.got.filter((f) => f.type === "vkey" && f.down === true);
const ups = (p: FakePage) => p.got.filter((f) => f.type === "vkey" && f.down === false && !f.lost);
const losts = (p: FakePage) => p.got.filter((f) => f.lost === true);
const beats = (p: FakePage) => p.got.filter((f) => f.type === "vbeat");
const lastPress = (p: FakePage) => String(downs(p).at(-1)?.press);

/** The office Mac's side for real, any number of laptops, and one clock; only the wire between them is made up. */
function world() {
  let t = 1_000_000;
  let timers: { at: number; fn: () => void }[] = [];
  const now = () => t;
  const later = (fn: () => void, ms: number) => { const x = { at: t + ms, fn }; timers.push(x); return () => { timers = timers.filter((y) => y !== x); }; };
  const wait = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      await settle();
      const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((x) => x !== next);
      t = next.at;
      next.fn();
    }
    t = end;
  };

  /** The pages of one dashboard. */
  function dashboard() {
    const pages = new Map<Ws, FakePage>();
    return {
      pages, sockets: { [Symbol.iterator]: () => pages.keys() },
      add(data: Partial<WsData>, f: Partial<PageFacts> = {}): FakePage {
        const p: FakePage = { ws: { readyState: 1, data: { hello: true, ...data } } as unknown as Ws, got: [], facts: { talk: false, mic: false, inputAt: 0, ...f } };
        pages.set(p.ws, p);
        return p;
      },
    };
  }

  const office = dashboard();
  const wires = new Map<Ws, (f: Frame) => void>();
  const send = (ws: Ws, f: unknown) => (wires.has(ws) ? wires.get(ws)!(f as Frame) : void office.pages.get(ws)?.got.push(f as Frame)); // a closed one takes nothing
  const page = (ws: Ws) => office.pages.get(ws)?.facts ?? null;
  const silent = new WeakSet<Ws>();
  const linked = createLinked({ sockets: office.sockets, port: PORT, send, page, silent, lang: () => "en", now, later });
  const officeOwn = createOutside({ silent, off: false, sockets: office.sockets, port: PORT, send, page, lang: () => "en", now, later, openDashboard: () => {} });

  let macs = 0;
  /** `mac`: its hardware's id, by default another one each time; null when it can't be read. */
  function laptop(o: { port?: number; browser?: boolean; session?: () => Response; mac?: string | null } = {}) {
    const port = o.port ?? TUNNEL;
    const mac = o.mac === undefined ? `mac-${++macs}` : o.mac;
    const home = dashboard();
    const signs: KeySign[] = [], sent: Frame[] = [], log: string[] = [], opened: number[] = [], asked: number[] = [];
    const at = { browser: o.browser ?? true, asks: null as Promise<void> | null, dead: false, lsofFails: false, macAsked: 0, sessions: 0, sockets: 0, homeOpened: 0, hostUp: true, streams: 0 };
    let stream: StreamOptions | null = null;
    let wire: { s: LinkSocket; ws: Ws } | null = null;
    const own = createOutside({
      silent: new WeakSet(), off: false, sockets: home.sockets, port: PORT, send: (ws, f) => void home.pages.get(ws)!.got.push(f as Frame), page: (ws) => home.pages.get(ws)?.facts ?? null,
      openDashboard: () => void at.homeOpened++, lang: () => "en", now, later,
    });
    /** The connection ends at both ends. */
    const cut = (code = 1006) => {
      const w = wire;
      wire = null;
      if (!w) return;
      Object.assign(w.ws, { readyState: 3 });
      wires.delete(w.ws);
      linked.leave(w.ws);
      w.s.onclose?.call(w.s as WebSocket, { code } as CloseEvent);
    };
    const socket: LinksDeps["socket"] = (url, headers) => {
      at.sockets++;
      expect([url, headers]).toEqual([`ws://127.0.0.1:${port}/api/managers/ws?link=keys`, { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` }]);
      const ws = { readyState: 1, data: { hello: true, link: true, hostPort: port }, close: () => (wire?.ws === ws ? cut() : void wires.delete(ws)) } as unknown as Ws;
      const tell = (f: Frame) => { if (!at.dead) s.onmessage?.call(s as WebSocket, { data: JSON.stringify(f) } as MessageEvent); };
      const s: LinkSocket = {
        onopen: null, onmessage: null, onclose: null,
        close: () => { if (wire?.s === s && !at.dead) cut(1000); },
        send(raw) {
          const f = JSON.parse(String(raw)) as Frame;
          sent.push(f);
          if (at.dead) return;
          if (f.type !== "hello") return linked.onFrame(ws, f);
          if (f.token !== TOKEN) return queueMicrotask(() => cut(4401));
          tell({ type: "ready", you: "loopback#1" });
          linked.join(ws, f.page);
        },
      };
      wire = { s, ws };
      wires.set(ws, tell);
      queueMicrotask(() => s.onopen?.call(s as WebSocket, {} as Event));
      return s;
    };
    const rules = createLinks({
      own, socket, now, later, log: (l) => void log.push(l),
      stream: (_req, opts) => {
        at.streams++;
        if (!at.hostUp) queueMicrotask(() => opts.onError?.(new HostDownError("no host")));
        else stream = opts;
        return () => { if (stream === opts) stream = null; };
      },
      fetch: async (url) => {
        at.sessions++;
        expect(url).toBe(`http://127.0.0.1:${port}/api/session`);
        return o.session?.() ?? Response.json({ write: true, token: TOKEN, links: true });
      },
      browser: async (p) => { asked.push(p); await at.asks; if (at.lsofFails) throw new Error("no lsof"); return at.browser; },
      computer: async () => { at.macAsked++; if (mac === null) throw new Error("no ioreg"); return mac; },
      openDashboard: (p) => void opened.push(p),
    });
    const event = (ev: KeysEvent) => rules.event(ev);
    const key = (id: "dictate" | "conversation" = "dictate", down = true) => event({ ev: "key", id, down });
    return {
      at, rules, event, key, signs, sent, log, opened, asked, cut, home,
      tap: () => (key(), key("dictate", false)),
      shows: (on = true) => event({ ev: "sign", on }),
      tunnels: async (list: TunnelView[]) => { stream!.onEvent({ type: "remotes", remotes: list }); await settle(); },
      hostStops: () => stream!.onClose?.(),
      /** A frame as it could come from a laptop, or from the office. */
      inject: (f: Frame) => linked.onFrame(wire!.ws, f),
      receive: (f: Frame) => wires.get(wire!.ws)!({ type: "vlink", ...f }),
      page: (f?: Partial<PageFacts>) => home.add({ own: true }, f),
      answer: (p: FakePage, state: State, say?: string) => own.onFrame(p.ws, { type: "vkeyed", press: lastPress(p), state, say }),
      attach: () => rules.attach({ sign: (s) => void signs.push(s) }),
      /** Its listener runs and its tunnel is connected. */
      async start() {
        rules.attach({ sign: (s) => void signs.push(s) });
        await this.tunnels([tunnel("connected", port)]);
        return this;
      },
    };
  }

  return {
    wait, laptop, linked, officeOwn, timers: () => timers.length,
    async page(f: Partial<PageFacts> = {}, hostPort = TUNNEL) {
      const p = office.add({ hostPort }, f);
      linked.page(p.ws, true);
      await settle();
      return p;
    },
    /** A page's socket that did not say hello yet, and its hello. */
    connects: () => office.add({ hostPort: TUNNEL, hello: false }, { inputAt: 5 }),
    async helloes(p: FakePage) {
      p.ws.data.hello = true;
      linked.page(p.ws, true);
      await settle();
    },
    /** Its socket closed. */
    async closes(p: FakePage) {
      office.pages.delete(p.ws);
      linked.page(p.ws, false);
      await settle();
    },
    /** Any message of it, as managers.ws.ts takes it. */
    hears(p: FakePage) { if (silent.delete(p.ws)) linked.changed(); },
    set(p: FakePage, f: Partial<PageFacts>) { Object.assign(p.facts, f); linked.changed(); },
    answer: (p: FakePage, state: State, say?: string) => linked.keyed(p.ws, { type: "vkeyed", press: lastPress(p), state, say }),
  };
}

/** A page in the office, open on the laptop, records with its sign shown there. */
async function recording() {
  const w = world();
  const l = await w.laptop().start();
  const p = await w.page({ inputAt: 5 });
  l.tap();
  w.answer(p, "on", "Dictating");
  l.shows();
  return { w, l, p };
}

describe("which dashboard", () => {
  test("case 1: a tap goes to the tunnel's page with one press id, the sign follows, the second tap ends it", async () => {
    const { w, l, p } = await recording();
    expect(downs(p).length).toBe(1);
    expect(ups(p).map((f) => f.press)).toEqual([lastPress(p)]);
    expect(l.signs).toEqual([{ kind: "on", text: "Dictating" }]);
    await w.wait(4000);
    expect([beats(p).length, losts(p).length]).toEqual([3, 0]);
    l.tap();
    expect(downs(p).length).toBe(2);
    w.answer(p, "off");
    expect(l.signs.at(-1)).toEqual({ kind: "off" });
    await w.wait(10_000);
    expect([losts(p).length, l.at.homeOpened, l.opened.length]).toEqual([0, 0, 0]);
  });

  test("case 2: a held key let go before the answer: the same page gets the release", async () => {
    const w = world();
    const l = await w.laptop().start();
    const [own, p] = [l.page({ inputAt: 1 }), await w.page({ inputAt: 1_000_000 })];
    l.key();
    w.set(p, { inputAt: 0 }); // the own page would be the better one by now
    l.key("dictate", false);
    w.answer(p, "on");
    expect(ups(p).map((f) => f.press)).toEqual([lastPress(p)]);
    expect(own.got).toEqual([]);
  });

  test("case 3: the page used last gets it, but a dictate press goes to the remote page that records", async () => {
    const w = world();
    const l = await w.laptop().start();
    const [own, p] = [l.page({ inputAt: 999_000 }), await w.page({ inputAt: 500_000 })];
    l.tap();
    expect([downs(own).length, downs(p).length]).toEqual([1, 0]);
    l.answer(own, "off");
    w.set(p, { mic: true });
    l.tap();
    expect([downs(own).length, downs(p).length]).toEqual([1, 1]);
  });

  test("case 3: a page that was never used comes after one used before a restart", async () => {
    const w = world();
    const l = await w.laptop().start();
    const own = l.page({ inputAt: 0 });
    const p = await w.page({ inputAt: -5000 });
    l.tap();
    expect([own.got.length, downs(p).length]).toEqual([0, 1]);
  });

  test("case 3: a second tap before the first answer stays on the same page", async () => {
    const w = world();
    const l = await w.laptop().start();
    const p = await w.page({ inputAt: 5 });
    l.tap();
    const own = l.page({ mic: true, inputAt: 1_000_000 });
    l.tap();
    expect([downs(p).length, own.got.length]).toEqual([2, 0]);
  });

  test("case 4: no page anywhere: the laptop's own dashboard opens, the link gets nothing", async () => {
    const w = world();
    const l = await w.laptop().start();
    l.tap();
    expect([l.at.homeOpened, l.opened.length]).toEqual([1, 0]);
    expect(l.signs.at(-1)!.kind).toBe("note");
    expect(l.sent.filter((f) => f.ev)).toEqual([]);
  });

  test("case 5: the remote wants its dashboard, or its note is clicked: the laptop opens its end of the tunnel", async () => {
    const w = world();
    const l = await w.laptop().start();
    const p = await w.page({ inputAt: 5 });
    p.ws.data.hello = false; // gone, and the laptop does not know it yet
    l.tap();
    expect([l.opened, l.at.homeOpened]).toEqual([[TUNNEL], 0]);
    expect(l.signs.at(-1)!.kind).toBe("note");
    await w.wait(6000);
    p.ws.data.hello = true;
    w.linked.changed();
    l.tap();
    w.answer(p, "blocked", "Microphone not allowed");
    expect(l.signs.at(-1)).toEqual({ kind: "note", text: "Microphone not allowed" });
    l.event({ ev: "open" });
    expect([l.opened, l.at.homeOpened]).toEqual([[TUNNEL, TUNNEL], 0]);
  });

  test("case 12: the office Mac's own key never picks the laptop's page, also with a link", async () => {
    const w = world();
    await w.laptop().start();
    const p = await w.page({ mic: true, inputAt: 9 });
    w.officeOwn.attach({ sign: () => {} });
    w.officeOwn.event({ ev: "key", id: "dictate", down: true });
    expect(p.got).toEqual([]);
  });

  test("a tunnel on the dashboard's own port number gets no page: this computer's look the same", async () => {
    const w = world();
    const l = await w.laptop({ port: PORT }).start();
    const p = await w.page({ inputAt: 9 }, PORT);
    l.tap();
    expect([p.got.length, l.at.homeOpened]).toEqual([0, 1]);
  });

  test("case 4: with no tunnel, or a stopped host, every event goes to the own rules as before", async () => {
    const w = world();
    const l = w.laptop();
    l.at.hostUp = false;
    l.attach();
    const own = l.page();
    l.tap();
    l.answer(own, "on", "Dictating");
    l.shows();
    await w.wait(3000);
    expect([downs(own).length, ups(own).length, beats(own).length]).toEqual([1, 1, 2]);
    l.event({ ev: "stop" });
    expect([losts(own).length, l.signs.at(-1)!.kind]).toEqual([1, "off"]);
    expect(l.log).toEqual([]);
    l.at.hostUp = true;
    await w.wait(60_000);
    await l.tunnels([tunnel()]);
    expect(l.at.sockets).toBe(1);
    l.hostStops();
    const n = l.at.streams;
    await w.wait(5000);
    expect(l.at.streams).toBe(n + 1);
  });
});

describe("signs", () => {
  test("an old note of the other dashboard, its timer and a late \"gone\" leave the next recording alone", async () => {
    const w = world();
    const l = await w.laptop().start();
    const p = await w.page({ inputAt: 900_000 });
    l.tap();
    w.answer(p, "blocked", "Not allowed"); // its note goes away after 6 s
    l.shows();
    const own = l.page({ inputAt: 999_999 });
    await w.wait(3000);
    l.tap();
    l.answer(own, "on", "Dictating");
    l.shows();
    await w.wait(10_000);
    expect(l.signs).toEqual([{ kind: "note", text: "Not allowed" }, { kind: "on", text: "Dictating" }]);
    expect([losts(own).length, beats(own).length > 4]).toEqual([0, true]);
    l.answer(own, "off");
    w.set(p, { mic: true }); // the next one is the remote's, while the listener still takes the last sign away
    l.tap();
    w.answer(p, "on");
    l.shows(false);
    l.shows();
    await w.wait(3000);
    expect(losts(p).length).toBe(0);
  });

  test("a click on the sign ends the remote recording", async () => {
    const { l, p } = await recording();
    l.event({ ev: "stop" });
    expect([losts(p).length, l.signs.at(-1)!.kind]).toEqual([1, "off"]);
  });

  test("the sign that goes ends the remote recording", async () => {
    const { l, p } = await recording();
    l.shows(false);
    expect(losts(p).length).toBe(1);
  });

  test("frames that are not well formed are ignored on both sides, a sign's text is cut", async () => {
    const { w, l, p } = await recording();
    w.answer(p, "on", "x".repeat(200));
    expect(l.signs.at(-1)!.text!.length).toBe(80);
    const [signs, got] = [l.signs.length, p.got.length];
    const ws = { data: { hostPort: TUNNEL }, readyState: 1, close() {} } as unknown as Ws;
    w.linked.onFrame(ws, { type: "vlink", n: 1, ev: { ev: "stop" } }); // not a link
    const line = l.sent.length;
    for (const f of [{ n: 99, ev: { ev: "key", id: "format", down: true } }, { n: 99, ev: { ev: "locked", locked: 1 } }, { n: "99", ev: { ev: "stop" } }, { n: 1, ev: { ev: "stop" } }, { n: -1, ev: { ev: "stop" } }, { n: 99, ev: null }, { browser: "yes", tabs: 1 }, { browser: false }, { browser: null }]) l.inject(f);
    expect([l.signs.length, p.got.length, l.sent.length]).toEqual([signs, got, line]);
    for (const f of [{ sign: { kind: "big" } }, { sign: { kind: "on", text: 4 } }, { sign: null }, { n: 1, busy: 1, tabs: 1, pages: [] }, { n: 1, busy: false, tabs: 1, pages: [{ mic: 1 }] }, { n: 999, busy: false, tabs: 1, pages: [] }]) l.receive(f);
    l.tap();
    expect([l.signs.length, downs(p).length]).toEqual([signs, 2]);
  });
});

describe("lock, loss and silence", () => {
  test("case 6: locked while a remote page records: it is told, the sign goes, keys do nothing until unlocked", async () => {
    const { l, p } = await recording();
    l.event({ ev: "locked", locked: true });
    expect([losts(p).length, l.signs.at(-1)!.kind]).toEqual([1, "off"]);
    const n = p.got.length;
    l.tap();
    expect([p.got.length, l.at.homeOpened, l.opened.length]).toEqual([n, 0, 0]);
    l.event({ ev: "locked", locked: false });
    l.tap();
    expect(downs(p).length).toBe(2);
  });

  test("case 6: a link made while the screen is locked learns of it", async () => {
    const w = world();
    const l = w.laptop();
    l.attach();
    l.event({ ev: "locked", locked: true });
    await l.tunnels([tunnel()]);
    expect(l.sent.filter((f) => f.ev)).toEqual([{ type: "vlink", n: 1, ev: { ev: "locked", locked: true } }]);
  });

  test("case 7: the link closes while recording: the page is told, no sign, the next press works on what is left", async () => {
    const { w, l, p } = await recording();
    const own = l.page({ inputAt: 1 });
    l.cut();
    expect([losts(p).length, l.signs.at(-1)!.kind]).toEqual([1, "off"]);
    l.tap();
    expect(downs(own).length).toBe(1);
    l.answer(own, "off");
    await w.wait(5000);
    w.set(p, { mic: true });
    l.tap();
    expect(downs(p).length).toBe(2);
  });

  test("case 8: no answer for 2 s: the link is made again, and the press after that goes to the own page", async () => {
    const w = world();
    const l = await w.laptop().start();
    const [own, p] = [l.page({ inputAt: 1 }), await w.page({ inputAt: 900_000 })];
    l.at.dead = true;
    l.tap();
    await w.wait(1900);
    l.tap(); // still believed to be busy there
    expect(own.got).toEqual([]);
    await w.wait(100);
    l.tap();
    expect([downs(own).length, l.signs.at(-1)!.kind]).toEqual([1, "off"]);
    l.answer(own, "off");
    l.at.dead = false;
    await w.wait(5000);
    expect(l.at.sockets).toBe(2);
    l.tap(); // the line that died is still open there: the new one takes its place, else both would count
    expect(downs(p).length).toBe(1);
    expect(l.log.length).toBe(1);
  });

  test("case 11: the listener is switched off: every link closes and nothing is left running", async () => {
    const { w, l, p } = await recording();
    l.rules.attach(null);
    expect([losts(p).length, l.signs.at(-1)!.kind]).toEqual([1, "off"]);
    await w.wait(200_000);
    expect([l.at.sockets, w.timers()]).toEqual([1, 0]);
  });
});

describe("whose page", () => {
  test("case 9: two laptops on one port, both with a browser there: neither page gets a press", async () => {
    const w = world();
    const [a, b] = [await w.laptop().start(), await w.laptop().start()];
    const p = await w.page({ mic: true, inputAt: 9 });
    a.tap();
    b.tap();
    expect([p.got.length, a.at.homeOpened, b.at.homeOpened]).toEqual([0, 1, 1]);
    b.at.browser = false; // its browser is closed; asked again after 30 s
    await w.wait(30_000);
    a.tap();
    b.tap();
    expect([downs(p).length, a.at.homeOpened, b.at.homeOpened]).toEqual([1, 1, 2]);
  });

  test("case 9: a page that just came belongs to nobody until its laptop said so", async () => {
    const w = world();
    const l = await w.laptop().start();
    await w.page({ inputAt: 1 });
    l.at.browser = false;
    const adding = w.page({ inputAt: 9 }); // of another laptop, while this one's browser is gone
    l.tap();
    expect(l.at.homeOpened).toBe(1);
    const p = await adding;
    l.tap();
    expect(p.got).toEqual([]);
  });

  for (const second of [true, false]) {
    test(`a laptop that did not say yet blocks the port, then it says ${second}`, async () => {
      const w = world();
      const a = await w.laptop().start();
      const p = await w.page({ mic: true, inputAt: 9 });
      const b = w.laptop({ browser: second });
      const said = Promise.withResolvers<void>();
      b.at.asks = said.promise;
      await b.start(); // joined, nothing said
      a.tap();
      const p2 = await w.page({ inputAt: 99 }); // A says true again, B still nothing
      a.tap();
      expect([p.got.length, p2.got.length, a.at.homeOpened, a.opened.length]).toEqual([0, 0, 1, 0]);
      said.resolve();
      await settle();
      a.tap();
      b.tap();
      expect([downs(p).length, p2.got.length, b.at.homeOpened]).toEqual([second ? 0 : 1, 0, 1]);
    });
  }

  test("a laptop whose browser check fails blocks the port for the other one too", async () => {
    const w = world();
    const [a, b] = [await w.laptop().start(), await w.laptop({ browser: false }).start()];
    b.at.lsofFails = true;
    const p = await w.page({ inputAt: 9 });
    a.tap();
    b.tap();
    expect([p.got.length, a.at.homeOpened, b.at.homeOpened]).toEqual([0, 1, 1]);
    b.at.lsofFails = false;
    await w.wait(30_000);
    a.tap();
    expect(downs(p).length).toBe(1);
  });

  test("a page that outlives its laptop's link is nobody's until that laptop is back or the page closes", async () => {
    const w = world();
    const [a, b] = [await w.laptop().start(), await w.laptop().start()];
    const b1 = await w.page({ mic: true, inputAt: 9 });
    b.cut();
    a.tap();
    expect([b1.got.length, a.at.homeOpened]).toEqual([0, 1]);
    await w.wait(5000); // B's link is back, and says true
    a.tap();
    b.tap();
    expect([b1.got.length, b.at.sockets, b.at.homeOpened]).toEqual([0, 2, 1]);
    b.at.browser = false;
    await w.closes(b1);
    const a1 = await w.page({ inputAt: 1 });
    a.tap();
    expect([b1.got.length, downs(a1).length]).toEqual([0, 1]);
  });

  test("a laptop that is gone for good: a page that comes after that is the other one's", async () => {
    const w = world();
    const [a, b] = [await w.laptop().start(), await w.laptop().start()];
    const b1 = await w.page({ mic: true, inputAt: 9 });
    b.rules.attach(null);
    const a1 = await w.page({ inputAt: 1 });
    a.tap();
    expect([b1.got.length, downs(a1).length]).toEqual([0, 1]);
  });

  test("both links drop: the first one back does not get a page that may be the other one's", async () => {
    const w = world();
    const [a, b] = [await w.laptop().start(), await w.laptop().start()];
    const p = await w.page({ mic: true, inputAt: 9 });
    a.cut();
    b.cut();
    b.at.hostUp = false;
    b.hostStops(); // so B stays away
    await w.wait(5000);
    a.tap();
    expect([a.at.sockets, p.got.length]).toEqual([2, 0]);
    b.at.hostUp = true;
    b.at.browser = false;
    await w.wait(30_000);
    await b.tunnels([tunnel()]);
    a.tap();
    expect(downs(p).length).toBe(1);
  });

  test("a link that drops after it said false leaves the other laptop's page alone", async () => {
    const w = world();
    const [a, b] = [await w.laptop().start(), await w.laptop({ browser: false }).start()];
    const p = await w.page({ inputAt: 9 });
    b.cut();
    a.tap();
    expect(downs(p).length).toBe(1);
  });

  test("a link without an id that drops: the pages connected then are nobody's, also one that says hello later", async () => {
    const w = world();
    const a = await w.laptop().start();
    const [p, early] = [await w.page({ mic: true, inputAt: 9 }), w.connects()];
    const ws = { readyState: 1, data: { hello: true, link: true, hostPort: TUNNEL }, close() {} } as unknown as Ws;
    w.linked.join(ws, undefined);
    w.linked.leave(ws);
    await w.helloes(early);
    a.tap();
    expect([p.got.length, early.got.length, a.at.homeOpened]).toEqual([0, 0, 1]);
    const next = await w.page({ inputAt: 1 });
    a.tap();
    expect(downs(next).length).toBe(1);
  });

  test("one laptop alone: its app starts again, its pages come back and get the keys", async () => {
    const w = world();
    const old = await w.laptop().start();
    const before = await w.page({ inputAt: 9 });
    old.rules.attach(null);
    await w.closes(before);
    const l = await w.laptop().start();
    const p = await w.page({ inputAt: 9 });
    l.tap();
    expect([before.got.length, downs(p).length]).toEqual([0, 1]);
  });

  for (const noticed of [true, false]) {
    test(`one laptop alone: only its dashboard starts again, the old line ${noticed ? "closes" : "seems open"}: the open page gets the keys`, async () => {
      const w = world();
      const old = await w.laptop({ mac: "m1" }).start();
      const p = await w.page({ inputAt: 9 });
      old.at.dead = !noticed;
      old.rules.attach(null);
      const l = await w.laptop({ mac: "m1" }).start();
      l.tap();
      expect([downs(p).length, l.at.homeOpened]).toEqual([1, 0]);
    });
  }

  test("the computer's id is asked for once, for every line and every reconnect", async () => {
    const w = world();
    const l = w.laptop({ mac: "m1" });
    l.attach();
    expect(l.at.macAsked).toBe(0);
    await l.tunnels([tunnel()]);
    l.cut();
    await w.wait(5000);
    await l.tunnels([tunnel("reconnecting")]);
    await l.tunnels([tunnel()]);
    expect([l.at.macAsked, l.sent.filter((f) => f.type === "hello").map((f) => f.page)]).toEqual([1, ["m1", "m1", "m1"]]);
  });

  test("a computer whose id can't be read: one id for this run, one log line, and its page gets the keys", async () => {
    const w = world();
    const l = await w.laptop({ mac: null }).start();
    const p = await w.page({ inputAt: 9 });
    l.cut();
    await w.wait(5000);
    l.tap();
    const ids = l.sent.filter((f) => f.type === "hello").map((f) => f.page);
    expect([ids.length, new Set(ids).size, l.at.macAsked, downs(p).length]).toEqual([2, 1, 1, 1]);
    expect(ids[0]).toMatch(/^[\w-]{1,64}$/);
    expect(l.log.filter((x) => x.includes("ioreg"))).toEqual(["voice keys: read this computer's id: no ioreg"]);
  });

  test("the id in ioreg's answer: a hash, the same each time, another one for another Mac", () => {
    const out = (uuid: string) => `+-o J314sAP  <class IOPlatformExpertDevice, id 0x100000227>\n    {\n      "IOPlatformSerialNumber" = "TESTSERIAL"\n      "IOPlatformUUID" = "${uuid}"\n    }\n`;
    const uuid = "00000000-1111-2222-3333-444444444444"; // test-only
    const id = computerIn(out(uuid));
    expect(id).toBe(new Bun.CryptoHasher("sha256").update(`claude-manager voice link ${uuid}`).digest("hex").slice(0, 32));
    expect(id).toMatch(/^[\da-f]{32}$/);
    expect(computerIn(out(uuid))).toBe(id);
    expect(computerIn(out(uuid.replace("4444", "5555")))).not.toBe(id);
    for (const bad of ["", '"IOPlatformSerialNumber" = "TESTSERIAL"', out("")]) expect(computerIn(bad)).toBeNull();
  });

  test("a page that stopped answering is skipped until it says anything", async () => {
    const w = world();
    const l = await w.laptop().start();
    const [dead, live] = [await w.page({ mic: true, inputAt: 9 }), await w.page({ inputAt: 1 })];
    l.tap();
    await w.wait(1500);
    expect(l.signs.at(-1)!.text).toBe("The dashboard did not answer. Reload it.");
    l.tap();
    w.answer(live, "off");
    expect([downs(dead).length, downs(live).length]).toEqual([1, 1]);
    await w.closes(live);
    l.tap(); // only the silent one is left
    expect([downs(dead).length, l.at.homeOpened]).toEqual([1, 1]);
    w.hears(dead);
    l.tap();
    expect(downs(dead).length).toBe(2);
  });

  test("a browser check that fails is told as unknown, with one log line", async () => {
    const w = world();
    const l = w.laptop();
    l.at.lsofFails = true;
    await l.start();
    const p = await w.page({ inputAt: 9 });
    await w.wait(90_000);
    l.tap();
    expect(l.sent.at(-1)).toEqual({ type: "vlink", browser: null, tabs: 1 });
    expect([p.got.length, l.at.homeOpened, l.asked.length > 3, l.log]).toEqual([0, 1, true, [`voice keys: office: look for a browser on port ${TUNNEL}: no lsof`]]);
  });

  test("the browser check counts only others that are connected to the port", () => {
    const me = { pid: 10, name: "claude-manager" };
    const out = (pid: number, name: string, addr: string) => `p${pid}\nc${name}\nf20\nn${addr}\n`;
    expect(browserIn(out(7, "Google\\x20Chrome", "127.0.0.1:53122->127.0.0.1:6001"), 6001, me)).toBe(true);
    expect(browserIn(out(7, "firefox", "[::1]:53122->[::1]:6001"), 6001, me)).toBe(true);
    expect(browserIn(out(7, "ssh", "127.0.0.1:6001->127.0.0.1:53122"), 6001, me)).toBe(false);
    expect(browserIn(out(10, "bun", "127.0.0.1:5->127.0.0.1:6001") + out(11, "claude-manager", "127.0.0.1:6->127.0.0.1:6001"), 6001, me)).toBe(false);
    expect(browserIn(out(11, "claude-manager", "127.0.0.1:6->127.0.0.1:6001") + out(7, "Safari", "127.0.0.1:7->127.0.0.1:6001"), 6001, me)).toBe(true);
    expect(browserIn(out(7, "Safari", "127.0.0.1:7->127.0.0.1:16001"), 6001, me)).toBe(false);
    expect(browserIn("", 6001, me)).toBe(false);
  });
});

describe("case 10: remotes that take no keys", () => {
  const cases: [string, () => Response][] = [
    ["an old one", () => Response.json({ write: true, token: TOKEN })],
    ["a read-only one", () => Response.json({ write: false, token: null })],
  ];
  for (const [name, session] of cases) {
    test(`${name} is asked every minute while its tunnel is connected, and nothing is logged`, async () => {
      const w = world();
      const l = await w.laptop({ session }).start();
      for (const [ms, asked] of [[59_999, 1], [1, 2], [59_999, 2], [1, 3], [480_000, 11]] as const) {
        await w.wait(ms);
        expect(l.at.sessions).toBe(asked);
      }
      expect([l.at.sockets, l.log.length]).toEqual([0, 0]);
      await l.tunnels([tunnel("reconnecting")]);
      expect(w.timers()).toBe(0);
      await w.wait(200_000);
      expect(l.at.sessions).toBe(11);
      await l.tunnels([tunnel()]);
      expect(l.at.sessions).toBe(12);
      l.rules.attach(null);
      expect(w.timers()).toBe(0);
      await w.wait(200_000);
      expect(l.at.sessions).toBe(12);
    });
  }

  test("an old one that is updated while its tunnel stays up: a press reaches its page a minute later", async () => {
    const w = world();
    let links: true | undefined;
    const l = await w.laptop({ session: () => Response.json({ write: true, token: TOKEN, links }) }).start();
    const p = await w.page({ inputAt: 5 });
    links = true;
    await w.wait(60_000);
    l.tap();
    expect([l.at.sockets, downs(p).length, l.log.length]).toEqual([1, 1, 0]);
  });

  test("the minute between questions leaves the pause after a real failure at 5 s", async () => {
    const w = world();
    let status = 200;
    const l = await w.laptop({ session: () => Response.json({ write: true, token: TOKEN }, { status }) }).start();
    await w.wait(120_000);
    status = 502;
    await w.wait(60_000);
    expect(l.at.sessions).toBe(4);
    await w.wait(5000);
    expect(l.at.sessions).toBe(5);
  });

  test("a wrong token or a broken answer: growing pauses, one log line, no token in it", async () => {
    for (const session of [() => Response.json({ token: "wrong-token", links: true }), () => new Response("wrong-token"), () => new Response("", { status: 502 })]) {
      const w = world();
      const l = await w.laptop({ session }).start();
      await w.wait(5000 + 10_000 + 20_000 + 40_000);
      expect(l.at.sessions).toBe(5);
      await w.wait(600_000);
      expect(l.at.sessions).toBe(15);
      expect(l.log.length).toBe(1);
      expect(l.log[0]).not.toContain("wrong-token");
    }
  });

  test("a tunnel that goes down and up: the link goes and comes back, the page is told", async () => {
    const { w, l, p } = await recording();
    await l.tunnels([tunnel("reconnecting")]);
    expect([losts(p).length, l.signs.at(-1)!.kind]).toEqual([1, "off"]);
    await w.wait(100_000);
    expect(l.at.sockets).toBe(1);
    await l.tunnels([tunnel()]);
    l.tap();
    expect([l.at.sockets, downs(p).length, l.log.length]).toEqual([2, 2, 0]);
  });
});

/** A dashboard's hub and its session route behind a real server. */
function serveHub(opts: HubOptions = {}, readOnly = false) {
  let hub!: ManagersHub;
  let port = 0;
  const session = () => ({ readOnly, token: readOnly ? null : TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", port) });
  const inner = (req: Request, srv: Server<unknown>) =>
    new URL(req.url).pathname === "/api/session" ? handleRequest(req, null as unknown as Database, port, undefined, session())! : (hub.upgrade(req, srv) ?? new Response(null));
  const server = Bun.serve<WsData>({
    port: 0, hostname: "127.0.0.1", fetch: (req, srv) => gatedFetch(inner, session().access)(req, srv as unknown as Server<unknown>) as Response,
    websocket: { open: (ws) => hub.websocket.open!(ws), message: (ws, m) => hub.websocket.message!(ws, m), close: (ws, c, r) => hub.websocket.close!(ws, c, r) },
  });
  port = server.port!;
  hub = createManagersHub(session(), port, { subscribe: (() => () => {}) as never, ...opts });
  return { port, hub, stop: () => { hub.stop(); server.stop(true); } };
}

/** What `ssh -L` does, without ssh: bytes both ways. */
function forward(to: number) {
  type Data = { peer: Promise<Socket<{ from: Socket<Data> }>> };
  const open = new Set<Socket<Data>>();
  const listener = Bun.listen<Data>({
    hostname: "127.0.0.1", port: 0,
    socket: {
      open(s) {
        open.add(s);
        s.data = { peer: Bun.connect<{ from: Socket<Data> }>({ hostname: "127.0.0.1", port: to, data: { from: s }, socket: { data: (p, bytes) => void p.data.from.write(bytes), close: (p) => void p.data.from.end() } }) };
      },
      data: (s, bytes) => void s.data.peer.then((p) => p.write(bytes)),
      close: (s) => (open.delete(s), void s.data.peer.then((p) => p.end())),
    },
  });
  return { port: listener.port, stop: () => listener.stop(true) };
}

/** A page: a socket that says hello and tells what it gets. */
function client(port: number, heard: () => void, query = "") {
  const frames: Frame[] = [];
  const closed = { code: 0 };
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/managers/ws${query}`, { headers: { origin: `http://127.0.0.1:${port}` } } as never);
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", token: TOKEN, page: `p${port}` }));
  ws.onmessage = (e) => (frames.push(JSON.parse(String(e.data))), heard());
  ws.onclose = (e) => ((closed.code = e.code), heard());
  return { ws, frames, closed, say: (f: Frame) => ws.send(JSON.stringify(f)), of: (type: string) => frames.filter((f) => f.type === type) };
}

/** Resolves `until` when a frame arrived that makes it true. */
function listen() {
  let wake = () => {};
  return { heard: () => wake(), until: async (ok: () => boolean) => { while (!ok()) await new Promise<void>((r) => (wake = r)); } };
}

test("cases 1 and 7 with two real hubs and a TCP forward between them", async () => {
  const { heard, until } = listen();
  let homeOpened = 0;
  const [office, home] = [serveHub(), serveHub({ openDashboard: () => void homeOpened++ })];
  const wire = forward(office.port);
  const signs: KeySign[] = [];
  const links: WebSocket[] = [];
  const rules = createLinks({
    own: home.hub.outside, browser: async () => true, computer: async () => "mac", openDashboard: () => {}, log: () => {},
    stream: (_req, o) => (o.onEvent({ type: "remotes", remotes: [tunnel("connected", wire.port)] }), () => {}),
    socket: (url, headers) => { const s = new WebSocket(url, { headers } as never); links.push(s); s.addEventListener("message", heard); return s; },
  });
  const [mine, page] = [client(home.port, heard), client(wire.port, heard)];
  const vkeys = (p: typeof page) => p.of("vkey");
  try {
    await until(() => mine.of("changed").length > 0 && page.of("changed").length > 0);
    mine.say({ type: "vpage", audio: true, visible: false, input: true, ago: 60_000, talk: false, asks: true });
    page.say({ type: "vpage", audio: true, visible: true, input: true, talk: false, asks: true });
    page.say({ type: "ping" });
    mine.say({ type: "ping" });
    await until(() => mine.of("pong").length > 0 && page.of("pong").length > 0);
    let known = false;
    rules.attach({ sign: (s) => (signs.push(s), heard()) });
    await until(() => links.length > 0 || (void Bun.sleep(5).then(heard), false));
    links[0]!.addEventListener("message", (e) => { known ||= (JSON.parse(String(e.data)).pages?.length ?? 0) > 0; heard(); });
    await until(() => known);

    rules.event({ ev: "key", id: "dictate", down: true });
    rules.event({ ev: "key", id: "dictate", down: false });
    await until(() => vkeys(page).length === 2);
    const [down, up] = vkeys(page);
    expect([down!.down, up!.down, up!.press]).toEqual([true, false, down!.press]);
    page.say({ type: "vkeyed", press: down!.press, state: "on", say: "Dictating" });
    await until(() => signs.length === 1);
    expect(signs[0]).toEqual({ kind: "on", text: "Dictating" });
    rules.event({ ev: "sign", on: true });
    await until(() => page.of("vbeat").length > 0);
    expect([office.hub.clients(), vkeys(mine).length, homeOpened]).toEqual([1, 0, 0]);

    links[0]!.close();
    await until(() => signs.length === 2 && vkeys(page).length === 3);
    expect([vkeys(page)[2]!.lost, vkeys(page)[2]!.press, signs[1]]).toEqual([true, down!.press, { kind: "off" }]);
    rules.event({ ev: "key", id: "dictate", down: true });
    await until(() => vkeys(mine).length === 1);
    expect(vkeys(page).length).toBe(3);
  } finally {
    rules.attach(null);
    for (const ws of [mine.ws, page.ws]) ws.close();
    wire.stop();
    office.stop();
    home.stop();
  }
});

test("a link is no window and gets no news; other frames of it are ignored", async () => {
  const { heard, until } = listen();
  const office = serveHub();
  const wire = forward(office.port);
  const link = client(wire.port, heard, "?link=keys");
  try {
    await until(() => link.of("vlink").length > 0);
    link.say({ type: "sub", id: "../x" });
    link.say({ type: "vpage", audio: true, visible: true, input: true, talk: false });
    link.ws.send("no json");
    link.say({ type: "ping" });
    await until(() => link.of("pong").length > 0);
    expect(link.frames.map((f) => f.type)).toEqual(["ready", "vlink", "pong"]);
    expect(link.of("vlink")).toEqual([{ type: "vlink", n: 0, busy: false, tabs: 0, pages: [] }]);
    expect(office.hub.clients()).toBe(0);
  } finally {
    link.ws.close();
    wire.stop();
    office.stop();
  }
});

test("case 10: the session names `links` only where a dashboard can write, and a read-only one refuses the socket", async () => {
  const { heard, until } = listen();
  for (const readOnly of [false, true]) {
    const office = serveHub({}, readOnly);
    const wire = forward(office.port);
    const link = client(wire.port, heard, "?link=keys");
    try {
      const session = (await (await fetch(`http://127.0.0.1:${office.port}/api/session`)).json()) as Frame;
      expect(session.links).toBe(readOnly ? undefined : true);
      await until(() => link.closed.code !== 0 || link.of("ready").length > 0);
      expect(link.of("ready").length).toBe(readOnly ? 0 : 1);
    } finally {
      link.ws.close();
      wire.stop();
      office.stop();
    }
  }
});

test("a link on the dashboard's own port is refused: its pages would look like this computer's", async () => {
  const office = serveHub();
  try {
    const host = `127.0.0.1:${office.port}`;
    const ask = (query: string) => fetch(`http://${host}/api/managers/ws${query}`, { headers: { origin: `http://${host}` } });
    const res = await ask("?link=keys");
    expect([res.status, await res.json()]).toEqual([403, { error: "voice keys come only through a tunnel, to a dashboard that can write" }]);
    expect((await ask("")).status).toBe(400); // a page gets as far as the upgrade
  } finally {
    office.stop();
  }
});
