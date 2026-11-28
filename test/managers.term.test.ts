import { afterEach, describe, expect, test } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { CliError } from "../src/cli.error.ts";
import { saveConfig } from "../src/config/config.store.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { serveHost, type HandlerContext, type HostHandlers } from "../src/host/host.socket.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { pair, pairCode } from "../src/server/devices.store.ts";
import { MAX_COLS, MAX_INPUT_QUEUE, MAX_ROWS, MAX_TIN_BYTES } from "../src/server/managers.term.ts";
import { createManagersHub, type ManagersHub, type WsData } from "../src/server/managers.ws.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// test-only values
const TOKEN = "t".repeat(64);
const ID = "4b0cf840-1111-4222-8333-444455556666";
const PHONE_IP = "192.168.1.30";
const b64 = (s: string) => Buffer.from(s).toString("base64");

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

type Call = { verb: string; args: Record<string, unknown> };
/** A host on the temp socket: term.subscribe pushes a snapshot then one chunk; input verbs are recorded. */
function fakeHost(over: Partial<HostHandlers> = {}) {
  const st = { holder: null as unknown, termSubs: 0, closes: 0, term: [] as HandlerContext[], chat: [] as HandlerContext[], calls: [] as Call[] };
  const keyboard = (ev: HostEvent) => [...st.term, ...st.chat].forEach((c) => c.push(ev));
  const handlers: HostHandlers = {
    subscribe: (args, ctx) => {
      st.chat.push(ctx);
      ctx.push({ type: "snapshot", managerId: args.managerId, events: [] });
      return { subscribed: true };
    },
    status: () => ({ events: [] }) as never,
    "term.subscribe": (args, ctx) => {
      st.termSubs++;
      st.term.push(ctx);
      ctx.onClose(() => st.closes++);
      ctx.push({ type: "pty.snapshot", managerId: args.managerId, data: b64("hello "), cols: 80, rows: 24, keyboard: null });
      ctx.push({ type: "pty", managerId: args.managerId, data: b64("world") });
      return { subscribed: true, cols: 80, rows: 24 };
    },
    "term.input": (args) => (st.calls.push({ verb: "term.input", args }), { accepted: true }),
    "term.resize": (args) => (st.calls.push({ verb: "term.resize", args }), { ok: true }),
    "term.keyboard": (args) => {
      st.calls.push({ verb: "term.keyboard", args });
      const holder = args.take ? args.by : null;
      st.holder = holder;
      keyboard({ type: "pty.keyboard", managerId: args.managerId, holder });
      return { holder };
    },
    ...over,
  };
  const srv = serveHost({ handlers, log: () => {} });
  return { st, keyboard, stop: srv.stop };
}

function start(opts: { lan?: boolean; readOnly?: boolean; hub?: Parameters<typeof createManagersHub>[2] } = {}) {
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
  const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, opts.lan ? "0.0.0.0" : "127.0.0.1", port);
  const session: WriteSession = opts.readOnly ? { readOnly: true, token: null, access } : { readOnly: false, token: TOKEN, access };
  hub = createManagersHub(session, port, opts.hub);
  cleanups.push(() => server.stop(true), () => hub.stop());
  return port;
}

type Frame = Record<string, unknown>;
async function client(port: number, headers: Record<string, string> = {}, token: string | null = TOKEN) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/managers/ws`, { headers: { origin: `http://127.0.0.1:${port}`, ...headers } } as never);
  const frames: Frame[] = [];
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)));
  cleanups.push(() => ws.close());
  await new Promise<void>((r) => (ws.onopen = () => r()));
  const send = (f: Frame) => ws.send(JSON.stringify(f));
  /** Waits until `n` frames of `type` arrived; returns all of them (not removed). */
  const wait = async (type: string, n = 1) => {
    for (let i = 0; i < 100; i++) {
      const got = frames.filter((f) => f.type === type);
      if (got.length >= n) return got;
      await Bun.sleep(20);
    }
    throw new Error(`no ${n}x ${type}; got ${JSON.stringify(frames)}`);
  };
  send({ type: "hello", token });
  const you = String((await wait("ready"))[0]!.you);
  return { frames, send, wait, ws, you };
}

async function phone(port: number) {
  const r = await pair((await pairCode()).code, "phone", PHONE_IP);
  if (!r.ok) throw new Error(r.error);
  return { cookie: `cm_device=${r.token}`, id: r.device.id };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(20);
  expect(ok()).toBe(true);
};

describe("terminal frames on /api/managers/ws", () => {
  test("snapshot first, then frames; viewers share one host stream; a late viewer gets the scrollback so far", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const a = await client(port);
    a.send({ type: "tsub", id: ID, cols: 100, rows: 30 });
    await a.wait("pty");
    const term = a.frames.filter((f) => String(f.type).startsWith("pty"));
    expect(term).toEqual([
      { type: "pty.snapshot", managerId: ID, data: b64("hello "), cols: 80, rows: 24, keyboard: null },
      { type: "pty", managerId: ID, data: b64("world") },
    ]);
    const b = await client(port);
    b.send({ type: "tsub", id: ID });
    expect((await b.wait("pty.snapshot"))[0]).toEqual({ type: "pty.snapshot", managerId: ID, data: b64("hello world"), cols: 80, rows: 24, keyboard: null });
    host.st.term[0]!.push({ type: "pty", managerId: ID, data: b64("!") });
    expect((await a.wait("pty", 2))[1]!.data).toBe(b64("!"));
    expect((await b.wait("pty"))[0]!.data).toBe(b64("!"));
    expect(host.st.termSubs).toBe(1);
  });

  test("the last viewer leaving drops the host stream; a socket close counts as leaving", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const a = await client(port);
    const b = await client(port);
    a.send({ type: "tsub", id: ID });
    b.send({ type: "tsub", id: ID });
    await a.wait("pty");
    await b.wait("pty.snapshot");
    a.send({ type: "tunsub", id: ID });
    await Bun.sleep(80);
    expect(host.st.closes).toBe(0);
    b.ws.close();
    await until(() => host.st.closes === 1);
    expect(host.st.termSubs).toBe(1);
  });

  test("host restart → re-subscribes with backoff and viewers get a fresh snapshot", async () => {
    let host = fakeHost();
    cleanups.push(() => host.stop());
    const port = start({ hub: { resubscribeMs: 50 } });
    const c = await client(port);
    c.send({ type: "tsub", id: ID });
    await c.wait("pty.snapshot");
    host.stop();
    await Bun.sleep(150); // at least one failed reconnect while the host is down
    host = fakeHost();
    const snaps = await c.wait("pty.snapshot", 2);
    expect(snaps[1]).toMatchObject({ managerId: ID, data: b64("hello ") });
  });

  test("loopback input reaches the host as the socket's own loopback#<tag> (ready.you), never the client's by", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const c = await client(port);
    expect(c.you).toMatch(/^loopback#[0-9a-f]{8}$/);
    expect((await client(port)).you).not.toBe(c.you); // one identity per socket
    c.send({ type: "tkey", id: ID, take: true, by: "evil" });
    c.send({ type: "tin", id: ID, data: b64("ls\r"), by: "evil" });
    c.send({ type: "tresize", id: ID, cols: 120, rows: 40, by: "evil" });
    await until(() => host.st.calls.length === 3);
    expect(host.st.calls).toEqual([
      { verb: "term.keyboard", args: { managerId: ID, take: true, by: c.you } },
      { verb: "term.input", args: { managerId: ID, data: b64("ls\r"), by: c.you } },
      { verb: "term.resize", args: { managerId: ID, cols: 120, rows: 40, by: c.you } },
    ]);
    expect(c.frames.filter((f) => f.type === "terror")).toEqual([]);
  });

  test("a paired phone watches but may not type by default (403); terminalInput: paired lets it, as its device id", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start({ lan: true });
    const dev = await phone(port);
    const c = await client(port, { cookie: dev.cookie });
    c.send({ type: "tsub", id: ID });
    await c.wait("pty.snapshot");
    for (const f of [{ type: "tin", data: b64("x") }, { type: "tresize", cols: 90, rows: 20 }, { type: "tkey", take: true }]) c.send({ ...f, id: ID });
    const refused = await c.wait("terror", 3);
    expect(refused.map((f) => [f.id, f.status])).toEqual([[ID, 403], [ID, 403], [ID, 403]]);
    expect(String(refused[0]!.error)).toContain("terminalInput");
    expect(host.st.calls).toEqual([]);

    await saveConfig({ terminalInput: "paired" } as never);
    c.send({ type: "tin", id: ID, data: b64("x") });
    await until(() => host.st.calls.length === 1);
    expect(c.you).toMatch(new RegExp(`^${dev.id}#[0-9a-f]{8}$`));
    expect(host.st.calls[0]).toEqual({ verb: "term.input", args: { managerId: ID, data: b64("x"), by: c.you } });
  });

  test("two tabs of one paired device: B takes the keyboard, A loses it and is refused, closing B frees it", async () => {
    let host!: ReturnType<typeof fakeHost>;
    host = fakeHost({
      "term.input": (args) => {
        host.st.calls.push({ verb: "term.input", args });
        return { accepted: args.by === host.st.holder };
      },
    });
    cleanups.push(host.stop);
    await saveConfig({ terminalInput: "paired" } as never);
    const port = start({ lan: true });
    const dev = await phone(port);
    const a = await client(port, { cookie: dev.cookie });
    const b = await client(port, { cookie: dev.cookie });
    expect(a.you).not.toBe(b.you);
    expect(a.you.split("#")[0]).toBe(dev.id);
    expect(b.you.split("#")[0]).toBe(dev.id);
    for (const c of [a, b]) c.send({ type: "tsub", id: ID });
    await a.wait("pty.snapshot");
    await b.wait("pty.snapshot");

    a.send({ type: "tkey", id: ID, take: true });
    await a.wait("pty.keyboard");
    b.send({ type: "tkey", id: ID, take: true });
    await until(() => host.st.holder === b.you);
    expect((await a.wait("pty.keyboard", 2))[1]).toMatchObject({ holder: b.you });

    a.send({ type: "tin", id: ID, data: b64("x") });
    expect((await a.wait("terror"))[0]).toMatchObject({ id: ID, status: 409 });
    expect(host.st.calls.at(-1)).toMatchObject({ verb: "term.input", args: { by: a.you } });

    b.ws.close();
    await until(() => host.st.holder === null);
    expect(host.st.calls.at(-1)).toEqual({ verb: "term.keyboard", args: { managerId: ID, take: false, by: b.you } });
  });

  test("a read-only dashboard is view-only, even on loopback", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start({ readOnly: true });
    const c = await client(port, {}, null);
    c.send({ type: "tsub", id: ID });
    await c.wait("pty");
    c.send({ type: "tkey", id: ID, take: true });
    const [err] = await c.wait("terror");
    expect(err).toMatchObject({ id: ID, status: 403 });
    expect(String(err!.error)).toContain("read-only");
    expect(host.st.calls).toEqual([]);
  });

  test("terror: bad id and bad fields are 400, host errors keep their status, host down is 503", async () => {
    const port = start();
    const c = await client(port);
    c.send({ type: "tin", id: "../x", data: b64("x") });
    c.send({ type: "tresize", id: ID, cols: 0, rows: 10 });
    c.send({ type: "tkey", id: ID, take: "yes" });
    c.send({ type: "tin", id: ID, data: b64("x") }); // no host yet
    const errs = await c.wait("terror", 4);
    expect(errs.map((f) => f.status)).toEqual([400, 400, 400, 503]);

    const host = fakeHost({
      "term.input": () => {
        throw new CliError("keyboard held by phone-1", 1, "conflict");
      },
      "term.subscribe": () => {
        throw new CliError("no live terminal", 1, "conflict");
      },
    });
    cleanups.push(host.stop);
    c.send({ type: "tin", id: ID, data: b64("x") });
    await c.wait("terror", 5);
    c.send({ type: "tsub", id: ID });
    const more = (await c.wait("terror", 6)).slice(4);
    expect(more.map((f) => f.status)).toEqual([409, 409]);
    expect(more.map((f) => f.error)).toEqual(["keyboard held by phone-1", "no live terminal"]);
  });

  test("pty.keyboard from the chat and the terminal stream reaches a socket once per change", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const c = await client(port);
    c.send({ type: "sub", id: ID });
    c.send({ type: "tsub", id: ID });
    await c.wait("snapshot");
    await c.wait("pty.snapshot");
    const chatOnly = await client(port);
    chatOnly.send({ type: "sub", id: ID });
    await chatOnly.wait("snapshot");
    await until(() => host.st.chat.length === 1 && host.st.term.length === 1);
    c.send({ type: "tkey", id: ID, take: true });
    await c.wait("pty.keyboard");
    host.keyboard({ type: "pty.keyboard", managerId: ID, holder: c.you }); // a repeat on both streams
    host.keyboard({ type: "pty.keyboard", managerId: ID, holder: null });
    await c.wait("pty.keyboard", 2);
    await chatOnly.wait("pty.keyboard", 2);
    await Bun.sleep(80);
    const want = [
      { type: "pty.keyboard", managerId: ID, holder: c.you },
      { type: "pty.keyboard", managerId: ID, holder: null },
    ];
    expect(c.frames.filter((f) => f.type === "pty.keyboard")).toEqual(want);
    expect(chatOnly.frames.filter((f) => f.type === "pty.keyboard")).toEqual(want);
  });

  test("two loopback tabs: B takes, A sees it lost the keyboard and its input is refused; B closing releases as B", async () => {
    let holder: unknown = null;
    const host = fakeHost({
      "term.input": (args) => {
        if (args.by !== holder) throw new CliError(`keyboard held by ${holder}`, 1, "conflict");
        return { accepted: true };
      },
    });
    cleanups.push(host.stop);
    const port = start();
    const a = await client(port);
    const b = await client(port);
    for (const c of [a, b]) c.send({ type: "tsub", id: ID });
    await a.wait("pty.snapshot");
    await b.wait("pty.snapshot");
    a.send({ type: "tkey", id: ID, take: true });
    await b.wait("pty.keyboard");
    b.send({ type: "tkey", id: ID, take: true });
    const seen = await a.wait("pty.keyboard", 2);
    holder = b.you;
    expect(seen.map((f) => f.holder)).toEqual([a.you, b.you]); // A's holder !== A's you: lost
    a.send({ type: "tin", id: ID, data: b64("x") });
    expect((await a.wait("terror"))[0]).toMatchObject({ id: ID, status: 409, error: `keyboard held by ${b.you}` });
    const releases = () => host.st.calls.filter((c) => c.verb === "term.keyboard" && c.args.take === false);
    b.ws.close(); // per socket: released although A, another loopback viewer, is still subscribed
    await until(() => releases().length === 1);
    expect(releases()[0]).toEqual({ verb: "term.keyboard", args: { managerId: ID, take: false, by: b.you } });
    a.ws.close(); // A never held it: nothing more
    await Bun.sleep(150);
    expect(releases()).toHaveLength(1);
  });

  test("a phone socket holding the keyboard closing releases it as its own <deviceId>#<tag>", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start({ lan: true });
    await saveConfig({ terminalInput: "paired" } as never);
    const dev = await phone(port);
    const c = await client(port, { cookie: dev.cookie });
    c.send({ type: "tsub", id: ID });
    await c.wait("pty.snapshot");
    c.send({ type: "tkey", id: ID, take: true });
    await c.wait("pty.keyboard");
    c.ws.close();
    await until(() => host.st.calls.some((x) => x.verb === "term.keyboard" && x.args.take === false && x.args.by === c.you));
  });

  test("bounds: tin over 64 KiB decoded and out-of-range resizes are 400; the limits themselves pass", async () => {
    const host = fakeHost();
    cleanups.push(host.stop);
    const port = start();
    const c = await client(port);
    c.send({ type: "tin", id: ID, data: Buffer.alloc(MAX_TIN_BYTES + 1).toString("base64") });
    c.send({ type: "tresize", id: ID, cols: MAX_COLS + 1, rows: 24 });
    c.send({ type: "tresize", id: ID, cols: 80, rows: MAX_ROWS + 1 });
    const errs = await c.wait("terror", 3);
    expect(errs.map((f) => f.status)).toEqual([400, 400, 400]);
    expect(host.st.calls).toEqual([]);
    c.send({ type: "tin", id: ID, data: Buffer.alloc(MAX_TIN_BYTES).toString("base64") });
    c.send({ type: "tresize", id: ID, cols: MAX_COLS, rows: MAX_ROWS });
    await until(() => host.st.calls.length === 2);
    expect(c.frames.filter((f) => f.type === "terror")).toHaveLength(3);
  });

  test("input queue depth: frames past the cap are dropped with 429 and the rest still run in order", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: unknown[] = [];
    const port = start({ hub: { call: async (req) => (seen.push(req), await gate, { accepted: true }) } });
    const c = await client(port);
    const extra = 6;
    for (let i = 0; i < MAX_INPUT_QUEUE + extra; i++) c.send({ type: "tin", id: ID, data: b64(String(i)) });
    const dropped = await c.wait("terror", extra);
    expect(dropped.map((f) => f.status)).toEqual(Array(extra).fill(429));
    release();
    await until(() => seen.length === MAX_INPUT_QUEUE);
    c.send({ type: "tin", id: ID, data: b64("again") }); // the queue drained, so input works again
    await until(() => seen.length === MAX_INPUT_QUEUE + 1);
  });

  test("pty frames count toward the 1 MiB send buffer: over it closes with 4408", () => {
    let push!: (ev: HostEvent) => void;
    const stream = ((_req: unknown, o: { onEvent(ev: HostEvent): void }) => ((push = o.onEvent), () => {})) as never;
    const hub = createManagersHub({ readOnly: false, token: TOKEN }, 5757, { stream });
    cleanups.push(() => hub.stop());
    let buffered = 0;
    const closes: number[] = [];
    const fake = {
      data: { deviceId: null, by: "loopback", keyboard: "loopback#test", hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null },
      readyState: 1,
      send: (s: string) => ((buffered += s.length), 0),
      getBufferedAmount: () => buffered,
      close: (code: number) => (closes.push(code), (fake.readyState = 3)),
    };
    const ws = fake as unknown as ServerWebSocket<WsData>;
    hub.websocket.open!(ws);
    hub.websocket.message!(ws, JSON.stringify({ type: "hello", token: TOKEN }));
    hub.websocket.message!(ws, JSON.stringify({ type: "tsub", id: ID }));
    push({ type: "pty.snapshot", managerId: ID, data: "", cols: 80, rows: 24, keyboard: null });
    expect(closes).toEqual([]);
    push({ type: "pty", managerId: ID, data: "A".repeat(1024 * 1024) });
    expect(closes).toEqual([4408]);
    hub.websocket.close!(ws, 4408, "");
  });
});
