import type { Database } from "bun:sqlite";
import { addHostLabel } from "../src/nodes/remotes.names.ts";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { readFileSync, writeFileSync } from "node:fs";
import { managersTick, resetStoppedNote } from "../src/commands/dashboard.managers.tick.ts";
import { HostDownError, type hostSubscribe } from "../src/host/host.client.ts";
import type { Warning } from "../src/host/health.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { allowlists } from "../src/server/access.guard.ts";
import type { AtOnce } from "../src/server/at.once.wire.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { devicesPath, pair, pairCode, revoke } from "../src/server/devices.store.ts";
import { createFeeds, RESUBSCRIBE_JITTER, RESUBSCRIBE_MAX_MS, RESUBSCRIBE_MIN_MS, type Ws } from "../src/server/managers.hub.ts";
import { createManagersHub, type ManagersHub, type WsData } from "../src/server/managers.ws.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// test-only values
const TOKEN = "t".repeat(64);
const ID = "4b0cf840-1111-4222-8333-444455556666";
const PHONE_IP = "192.168.1.30";
const WARNING: Warning = { code: "policy-missing", severity: "warn", message: "No policy", primaryAction: { label: "Enable policy", verb: "policy.enable", args: {} } };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

let subscribeCalls = 0;
function fakeHost(): { stop(): void } {
  const handlers: HostHandlers = {
    subscribe: (args, ctx) => {
      if (args.managerId === "*") return { subscribed: true }; // the hub's host-wide voice feed, not a manager feed
      subscribeCalls++;
      setTimeout(() => {
        ctx.push({ type: "snapshot", managerId: args.managerId, events: [{ n: 0 }] });
        ctx.push({ type: "ev", managerId: args.managerId, ev: { n: 1 } });
        ctx.push({ type: "health", managerId: args.managerId, health: [WARNING] });
      }, 10);
      return { subscribed: true };
    },
    status: () => ({ manager: {}, events: [{ n: 0 }, { n: 1 }], openCalls: [], approvals: [] }) as never,
  };
  return serveHost({ handlers, log: () => {} });
}

/** A real Bun.serve with the hub behind the access gate; `lan` puts a non-loopback bind and peer IP in front. */
function start(opts: { lan?: boolean; hub?: Parameters<typeof createManagersHub>[2] } = {}) {
  let hub!: ManagersHub;
  const server = Bun.serve<WsData>({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req, srv) {
      const peer = { requestIP: () => ({ address: opts.lan ? PHONE_IP : "127.0.0.1" }), upgrade: (r: Request, o: { data: WsData }) => srv.upgrade(r, o) };
      return gatedFetch((r, s) => hub.upgrade(r, s) ?? new Response(null), session.access!)(req, peer as unknown as Server<unknown>);
    },
    websocket: { open: (ws) => hub.websocket.open!(ws), message: (ws, m) => hub.websocket.message!(ws, m), close: (ws, c, r) => hub.websocket.close!(ws, c, r) },
  });
  const port = server.port!;
  const session: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, opts.lan ? "0.0.0.0" : "127.0.0.1", port) };
  hub = createManagersHub(session, port, opts.hub);
  cleanups.push(() => server.stop(true), () => hub.stop());
  return { port, hub };
}

interface Client { frames: Record<string, unknown>[]; closed: Promise<{ code: number; at: number }>; ws: WebSocket; next(type: string): Promise<Record<string, unknown>> }

function connect(port: number, headers: Record<string, string> = {}): Client {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/managers/ws`, { headers: { origin: `http://127.0.0.1:${port}`, ...headers } } as never);
  const frames: Record<string, unknown>[] = [];
  const waiters: (() => void)[] = [];
  ws.onmessage = (e) => {
    frames.push(JSON.parse(String(e.data)));
    for (const w of waiters.splice(0)) w();
  };
  const closed = new Promise<{ code: number; at: number }>((resolve) => (ws.onclose = (e) => resolve({ code: e.code, at: Date.now() })));
  cleanups.push(() => ws.close());
  const next = async (type: string) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const i = frames.findIndex((f) => f.type === type);
      if (i >= 0) return frames.splice(i, 1)[0]!;
      await new Promise<void>((r) => (waiters.push(r), setTimeout(r, 50)));
    }
    throw new Error(`no ${type} frame; got ${JSON.stringify(frames)}`);
  };
  return { frames, closed, ws, next };
}
const opened = (c: Client) => new Promise<void>((r) => (c.ws.onopen = () => r()));
const hello = async (c: Client, token = TOKEN) => {
  await opened(c);
  c.ws.send(JSON.stringify({ type: "hello", token }));
};

describe("who counts as a page on this computer", () => {
  const viewed = { check: () => {}, on: () => true };
  /** Opens a page that can play; whether it is told that he does not hear it. */
  async function warned(headers: Record<string, string> = {}, hub: Parameters<typeof createManagersHub>[2] = { voice: { viewed } }) {
    const { port } = start({ hub: { subscribe: (() => () => {}) as never, ...hub } });
    const c = connect(port, headers);
    await opened(c);
    c.ws.send(JSON.stringify({ type: "hello", token: TOKEN, page: "a" }));
    await c.next("ready");
    c.ws.send(JSON.stringify({ type: "vpage", asks: true, audio: true, visible: true, input: false, talk: false }));
    c.ws.send(JSON.stringify({ type: "ping" }));
    await c.next("pong"); // what the vpage led to came before it
    return c.frames.some((f) => f.type === "vunheard" && f.on === true);
  }

  test("a page that came straight to this server's own port is here", async () => {
    expect(await warned()).toBe(true);
  });

  test("one through a tunnel is not", async () => {
    expect(await warned({ host: "127.0.0.1:1", origin: "http://127.0.0.1:1" })).toBe(false);
  });

  test("under bun test no look at who watches is made unless one is given", async () => {
    expect(await warned({}, {})).toBe(false);
  });
});

test("the computer that watches reads: the host is asked, and the page shows it and pauses it", async () => {
  const asked: object[] = [];
  const feed: ((e: object) => void)[] = [];
  const { port } = start({ hub: { subscribe: ((_id: string, on: (e: object) => void) => (feed.push(on), () => {})) as never, voice: { times: { ms: 200, margin: 0 }, viewed: { check: () => {}, on: () => true } }, ears: async (a) => void asked.push(a) } });
  const c = connect(port);
  await opened(c);
  c.ws.send(JSON.stringify({ type: "hello", token: TOKEN, page: "a" }));
  await c.next("ready");
  c.ws.send(JSON.stringify({ type: "vpage", asks: true, audio: true, visible: true, input: false, talk: false }));
  c.ws.send(JSON.stringify({ type: "ping" }));
  await c.next("pong");
  const host = async (e: object) => { feed.forEach((on) => on(e)); await Bun.sleep(5); };
  await Bun.sleep(250); // a server that just started first lets an earlier one's lease run out
  await host({ type: "ears", name: "air" });
  await host({ type: "voice", id: "c1", text: "one", at: Date.now(), managerId: ID, turn: "t1", seq: 0 });
  await host({ type: "ears", id: "c1", state: "started" });
  expect(asked).toEqual([{ want: true }, { play: "c1" }]);
  expect(await c.next("vears")).toMatchObject({ state: "speaking", name: "air", managerId: ID });
  expect(await c.next("voice")).toMatchObject({ id: "c1", elsewhere: true });
  c.ws.send(JSON.stringify({ type: "vears", do: "pause" }));
  expect(await c.next("vears")).toMatchObject({ state: "paused", name: "air" });
  expect(asked.at(-1)).toEqual({ stop: true });
});

describe("the host is told which pages are open", () => {
  /** A page of an earlier build: open and on from its hello. */
  async function openPage() {
    const { port } = start({ hub: { subscribe: (() => () => {}) as never } });
    const c = connect(port);
    await hello(c);
    await c.next("ready");
  }
  test("through voice.pages", async () => {
    const got = Promise.withResolvers<unknown>();
    cleanups.push(serveHost({ handlers: { "voice.pages": (a) => (got.resolve(a), {}) }, log: () => {} }).stop);
    await openPage();
    expect(await got.promise).toEqual({ open: 1, on: 1 });
  });
  test("a host that is down is one line in the log for the whole run of failures", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    cleanups.push(() => warn.mockRestore());
    const ws = () => ({ data: { hello: true }, readyState: 1, send: () => {}, getBufferedAmount: () => 0, close: () => {} }) as unknown as Ws;
    const feeds = createFeeds({ subscribe: (() => () => {}) as never });
    cleanups.push(() => feeds.stop());
    for (let i = 0; i < 3; i++) { feeds.watchVoice(ws()); await Bun.sleep(20); }
    expect(warn.mock.calls.map(([line]) => String(line)).filter((l) => l.includes("voice.pages"))).toHaveLength(1);
  });
});

describe("managers WebSocket", () => {
  test("no hello within the timeout → 4401; a wrong token → 4401", async () => {
    const { port } = start({ hub: { helloTimeoutMs: 100 } });
    expect((await connect(port).closed).code).toBe(4401);
    const c = connect(port);
    await hello(c, "wrong");
    expect((await c.closed).code).toBe(4401);
  });

  test("subscribe: snapshot then ev; health carries the UI link; one host subscription per manager", async () => {
    cleanups.push(fakeHost().stop);
    subscribeCalls = 0;
    const { port } = start();
    const a = connect(port);
    await hello(a);
    expect(await a.next("ready")).toEqual({ type: "ready", you: expect.stringMatching(/^loopback#[0-9a-f]{8}$/) }); // plain loopback: no `own`
    a.ws.send(JSON.stringify({ type: "subscribe", id: ID }));
    expect(await a.next("snapshot")).toEqual({ type: "snapshot", managerId: ID, events: [{ n: 0 }] });
    expect(await a.next("ev")).toEqual({ type: "ev", managerId: ID, ev: { n: 1 } });
    expect(((await a.next("health")).health as { link?: unknown }[])[0]!.link).toEqual({ href: "#/settings/protection" });
    const b = connect(port);
    await hello(b);
    b.ws.send(JSON.stringify({ type: "sub", id: ID }));
    expect(await b.next("snapshot")).toEqual({ type: "snapshot", managerId: ID, events: [{ n: 0 }, { n: 1 }] }); // catch-up via status
    expect(subscribeCalls).toBe(1);
    b.ws.send(JSON.stringify({ type: "ping" }));
    expect(await b.next("pong")).toEqual({ type: "pong" });
  });

  test("a sentence said at once goes to every page with that chat open, whole list; a stopped hub listens no more", async () => {
    const listeners = new Set<Parameters<AtOnce["on"]>[0]>();
    const { port, hub } = start({ hub: { subscribe: (() => () => {}) as never, atOnce: { on: (cb) => (listeners.add(cb), () => void listeners.delete(cb)) } } });
    const open = async (id: string) => {
      const c = connect(port);
      await hello(c);
      await c.next("ready");
      c.ws.send(JSON.stringify({ type: "sub", id }));
      return c;
    };
    const [a, b, other] = [await open(ID), await open(ID), await open("5c1df951-2222-4333-8444-555566667777")];
    const settled = async () => { for (const c of [a, b, other]) { c.ws.send(JSON.stringify({ type: "ping" })); await c.next("pong"); } };
    await settled();
    const items = ["a", "b"].map((id) => ({ id, after: "u", text: "Saya cek dulu.", at: "2027-01-02T10:00:00.000Z", kind: "neutral" as const }));
    for (const cb of listeners) cb(ID, items);
    await settled();
    const got = (c: Client) => c.frames.filter((f) => f.type === "atonce");
    expect([got(a), got(b), got(other)]).toEqual([[{ type: "atonce", managerId: ID, items }], [{ type: "atonce", managerId: ID, items }], []]);
    expect(listeners.size).toBe(1);
    hub.stop();
    expect(listeners.size).toBe(0);
  });

  test("host restart → re-subscribes and the client gets a fresh snapshot", async () => {
    let host = fakeHost();
    cleanups.push(() => host.stop());
    const { port } = start({ hub: { resubscribeMs: 50 } });
    const c = connect(port);
    await hello(c);
    c.ws.send(JSON.stringify({ type: "sub", id: ID }));
    await c.next("snapshot");
    host.stop();
    await Bun.sleep(150); // at least one failed reconnect while the host is down
    host = fakeHost();
    expect((await c.next("snapshot")).managerId).toBe(ID);
  });

  test("host down: re-subscribe backs off min → cap with jitter, and resets after a snapshot", async () => {
    const at: number[] = [];
    let lastClose: (() => void) | undefined;
    const subscribe: typeof hostSubscribe = (id, onEvent, o = {}) => {
      at.push(Date.now());
      const up = at.length >= 5; // the host is back for the fifth attempt
      lastClose = o.onClose;
      setTimeout(() => (up ? onEvent({ type: "snapshot", managerId: id, events: [] }) : o.onError?.(new HostDownError("down"))), 0);
      return () => {};
    };
    const feeds = createFeeds({ subscribe, resubscribeMs: 20, resubscribeMaxMs: 80 });
    cleanups.push(feeds.stop);
    const ws = { data: { deviceId: null, hello: true, subs: new Set(), helloTimer: null }, readyState: 1, send: () => 0, getBufferedAmount: () => 0, close: () => {} };
    feeds.join(ID, ws as unknown as Ws);
    const until = async (n: number) => {
      for (let i = 0; i < 200 && at.length < n; i++) await Bun.sleep(2);
      expect(at.length).toBeGreaterThanOrEqual(n);
    };
    await until(5);
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    for (const [gap, want] of gaps.map((g, i) => [g, [20, 40, 80, 80][i]!])) {
      expect(gap).toBeGreaterThanOrEqual(want! - 2);
      expect(gap).toBeLessThan(want! * (1 + RESUBSCRIBE_JITTER) + 40);
    }
    await Bun.sleep(10); // the fifth attempt's snapshot lands and resets the delay
    const before = Date.now();
    lastClose!();
    await until(6);
    expect(at[5]! - before).toBeLessThan(60); // back to ~20 ms, not 80
  });

  test("the hub defaults back off 1 s → 15 s", () => {
    expect([RESUBSCRIBE_MIN_MS, RESUBSCRIBE_MAX_MS]).toEqual([1000, 15_000]);
  });

  test("a revoked device's socket closes with 4403 within 1 s (API revoke and a CLI edit of devices.json)", async () => {
    const { port } = start({ lan: true });
    const device = async (name: string) => {
      const r = await pair((await pairCode()).code, name, PHONE_IP);
      if (!r.ok) throw new Error(r.error);
      return { cookie: `cm_device=${r.token}`, id: r.device.id };
    };
    const [one, two] = [await device("one"), await device("two")];
    const a = connect(port, { cookie: one.cookie });
    await hello(a);
    await a.next("ready");
    const t0 = Date.now();
    await revoke(one.id);
    const closedA = await a.closed;
    expect([closedA.code, closedA.at - t0 < 1000]).toEqual([4403, true]);

    const b = connect(port, { cookie: two.cookie });
    await hello(b);
    await b.next("ready");
    const file = JSON.parse(readFileSync(devicesPath(), "utf8"));
    file.devices = [];
    const t1 = Date.now();
    writeFileSync(devicesPath(), JSON.stringify(file)); // what another process (the CLI) does
    const closedB = await b.closed;
    expect(closedB.code).toBe(4403);
    expect(closedB.at - t1).toBeLessThan(1500);
  });

  test("ready tells a paired device on another computer that the page is not on this one", async () => {
    const { port } = start({ lan: true });
    const r = await pair((await pairCode()).code, "phone", PHONE_IP);
    if (!r.ok) throw new Error(r.error);
    const a = connect(port, { cookie: `cm_device=${r.token}` });
    await hello(a);
    expect((await a.next("ready")).own).toBe(false);
  });

  test("upgrade refusals: bad Origin or Host → 403, phone without a cookie → 401; no CORS headers", async () => {
    const lan = start({ lan: true });
    const loop = start();
    const up = (port: number, headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}/api/managers/ws`, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers } });
    const evil = await up(loop.port, { origin: "http://evil.example" });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    expect((await up(loop.port, {})).status).toBe(403); // no Origin at all
    expect((await up(loop.port, { origin: `http://127.0.0.1:${loop.port}`, host: "evil.example" })).status).toBe(403);
    expect((await up(lan.port, { origin: `http://127.0.0.1:${lan.port}` })).status).toBe(401);
  });

  test("through an ssh tunnel (loopback peer, localhost on another port) the upgrade works; foreign host, proxy header and mismatched Origin are refused", async () => {
    const loop = start();
    const T = "localhost:5858"; // test-only: the laptop's end of the tunnel
    const up = (headers: Record<string, string>) =>
      fetch(`http://127.0.0.1:${loop.port}/api/managers/ws`, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers } });
    expect((await up({ host: T, origin: `http://${T}` })).status).not.toBe(403);
    expect((await up({ host: "evil.example:5858", origin: "http://evil.example:5858" })).status).toBe(403);
    expect((await up({ host: T, origin: `http://${T}`, "x-forwarded-for": "10.0.0.2" })).status).toBe(403);
    expect((await up({ host: T, origin: "http://localhost:9999" })).status).toBe(403);
    expect((await up({ host: T, origin: "http://evil.example" })).status).toBe(403);
    const N = "noc-1.localhost:5859"; // test-only: a remote's readable name
    addHostLabel("noc-1"); // the laptop registers it with `nodes label`
    expect((await up({ host: "other.localhost:5859", origin: "http://other.localhost:5859" })).status).toBe(403); // an unregistered label
    expect((await up({ host: N, origin: `http://${N}` })).status).not.toBe(403);
    expect((await up({ host: N, origin: `http://${T}` })).status).toBe(403);
    expect((await up({ host: "localhost.evil.example:5859", origin: "http://localhost.evil.example:5859" })).status).toBe(403);
  });

  test("drive: dactive picks the visible tab, only its dresult reaches the host; unknown frames still answer an error", async () => {
    let push: (e: unknown) => void = () => {};
    const done: [string, unknown][] = [];
    const subscribe = ((_id: string, on: (e: unknown) => void) => ((push = on), () => {})) as unknown as typeof hostSubscribe;
    const { port } = start({ hub: { subscribe, drive: { done: async (id, result) => done.push([id, result]) } } });
    const [a, b] = [connect(port), connect(port)];
    await Promise.all([hello(a), hello(b)]);
    await Promise.all([a.next("ready"), b.next("ready")]);
    b.ws.send(JSON.stringify({ type: "dactive", visible: true }));
    a.ws.send(JSON.stringify({ type: "dactive", visible: true })); // a is the latest active
    b.ws.send(JSON.stringify({ type: "ping" }));
    a.ws.send(JSON.stringify({ type: "ping" }));
    await Promise.all([a.next("pong"), b.next("pong")]); // dactive handled before the ping answer
    push({ type: "drive", id: "op-1", by: "Otter", at: 1, args: { op: "look" } });
    expect(await a.next("drive")).toMatchObject({ id: "op-1", by: "Otter" });
    const ok = { ok: true, done: "looked" };
    b.ws.send(JSON.stringify({ type: "dresult", id: "op-1", result: ok })); // not the target: ignored
    a.ws.send(JSON.stringify({ type: "dresult", id: "op-1", result: ok }));
    a.ws.send(JSON.stringify({ type: "nope" }));
    expect(await a.next("error")).toMatchObject({ error: expect.stringContaining("nope") });
    expect(done).toEqual([["op-1", ok]]);
    expect(b.frames.some((f) => f.type === "drive")).toBe(false);
  });

  test("a send buffer over 1 MiB closes the socket with 4408", () => {
    const hub = createManagersHub({ readOnly: false, token: TOKEN }, 5757);
    cleanups.push(() => hub.stop());
    const closes: number[] = [];
    const fake = {
      data: { deviceId: null, by: "loopback", keyboard: "loopback#test", hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null },
      readyState: 1,
      send: () => 0,
      getBufferedAmount: () => 2 * 1024 * 1024,
      close: (code: number) => {
        closes.push(code);
        fake.readyState = 3;
      },
    };
    const ws = fake as unknown as ServerWebSocket<WsData>;
    hub.websocket.open!(ws);
    hub.websocket.message!(ws, JSON.stringify({ type: "hello", token: TOKEN }));
    expect(closes).toEqual([4408]);
    hub.websocket.close!(ws, 4408, "");
  });
});

describe("managersTick (ensureHost gating)", () => {
  const db = null as unknown as Database; // test-only: the watcher stub never touches it
  afterEach(resetStoppedNote); // don't leave the once-per-stop note set for later files
  const deps = (managers: number, ensure: () => Promise<{ started: boolean; pid: number }>, queued = false) => {
    const seen = { ensure: 0, watcher: 0 };
    return {
      seen,
      deps: {
        managerCount: () => managers,
        brainQueued: () => queued,
        ensure: async () => (seen.ensure++, ensure()),
        watcher: async () => (seen.watcher++, {}),
      },
    };
  };
  const up = async () => ({ started: false, pid: 1 });

  test("no managers and an empty brain queue → no host start, no watcher (a dashboard client alone doesn't count)", async () => {
    const t = deps(0, up);
    expect(await managersTick(db, false, new Date(), t.deps)).toBeNull();
    expect(t.seen).toEqual({ ensure: 0, watcher: 0 });
  });

  test("managers in host state → ensureHost once, then the watcher", async () => {
    const t = deps(2, up);
    expect(await managersTick(db, false, new Date(), t.deps)).toBeNull();
    expect(t.seen).toEqual({ ensure: 1, watcher: 1 });
  });

  test("a non-empty brain queue → ensureHost once, then the watcher", async () => {
    const t = deps(0, up, true);
    expect(await managersTick(db, false, new Date(), t.deps)).toBeNull();
    expect(t.seen).toEqual({ ensure: 1, watcher: 1 });
  });

  test("the owner stop marker → ensureHost reports it, no watcher", async () => {
    const t = deps(1, async () => ({ started: false, pid: 0, stoppedByOwner: true }) as never);
    const log = spyOn(console, "log").mockImplementation(() => {});
    expect(await managersTick(db, false, new Date(), t.deps)).toBeNull();
    log.mockRestore();
    expect(t.seen).toEqual({ ensure: 1, watcher: 0 });
  });

  test("read-only never starts the host", async () => {
    const t = deps(3, up);
    expect(await managersTick(db, true, new Date(), t.deps)).toBeNull();
    expect(t.seen.ensure).toBe(0);
  });

  test("a failed start becomes a sync warning, never a throw; the watcher is skipped", async () => {
    const t = deps(1, async () => {
      throw new HostDownError("claude-manager host restart cap reached");
    });
    expect(await managersTick(db, false, new Date(), t.deps)).toBe("managers host: claude-manager host restart cap reached");
    expect(t.seen.watcher).toBe(0);
  });

  test("a broken host state file is a warning too", async () => {
    const broken = { managerCount: () => { throw new Error("invalid host state JSON"); } };
    expect(await managersTick(db, false, new Date(), broken)).toBe("managers host: invalid host state JSON");
  });
});
