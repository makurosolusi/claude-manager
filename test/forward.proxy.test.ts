import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_ACTIVE_PER_FORWARD, RECENT_CLIENTS, startForwardProxies, STATS_PUSH_MS, TUNNEL_DOWN, type ForwardProxies } from "../src/nodes/forward.proxy.ts";

// Real loopback ports and a unix socket echo server standing in for ssh -L's socket file; no ssh runs.
const KEY = "n:p";
let servers: Server[], clients: Socket[], proxies: ForwardProxies, sock: string, logs: string[], changes: number, timers: { fn: () => void; ms: number }[];

beforeEach(() => {
  servers = []; clients = []; logs = []; changes = 0; timers = [];
  sock = join(mkdtempSync(join(tmpdir(), "fp-")), "e.sock");
  proxies = startForwardProxies({
    suggest: async (p) => p + 1, onChange: () => { changes++; }, log: (l) => logs.push(l), socketOf: () => sock,
    setTimer: (fn, ms) => { const t = { fn: () => { timers = timers.filter((x) => x !== t); fn(); }, ms }; timers.push(t); return () => { timers = timers.filter((x) => x !== t); }; },
  });
});
afterEach(() => { proxies.dispose(); for (const c of clients) c.destroy(); for (const s of servers) s.close(); });

const until = async (cond: () => boolean, what: string) => {
  for (let i = 0; i < 200 && !cond(); i++) await Bun.sleep(10);
  if (!cond()) throw new Error(`timed out waiting for ${what}`);
};
const listenOn = (srv: Server, ...args: unknown[]): Promise<number | null> => new Promise((resolve) => {
  servers.push(srv);
  srv.once("error", () => resolve(null));
  (srv.listen as (...a: unknown[]) => void)(...args, () => resolve((srv.address() as { port: number }).port));
});
const echo = () => listenOn(createServer((s) => { s.on("error", () => {}); s.pipe(s); }), sock);
const freePort = async (): Promise<number> => {
  const s = createServer();
  const p = (await listenOn(s, 0, "127.0.0.1"))!;
  await new Promise((r) => s.close(r));
  return p;
};
const open = (port: number, host = "127.0.0.1"): Promise<Socket> => new Promise((resolve, reject) => {
  const c = connect({ host, port });
  clients.push(c);
  c.on("error", () => {});
  c.once("connect", () => resolve(c));
  c.once("close", () => reject(new Error("closed before connect")));
});
const read = (c: Socket, n: number): Promise<string> => new Promise((resolve) => {
  let got = "";
  c.on("data", (d) => { got += d; if (got.length >= n) resolve(got); });
});
const stats = () => proxies.view(KEY)!.stats;
const row = (port: number, paused = false) => [{ key: KEY, localPort: port, paused }];

test("a client is piped to the socket and its connection and bytes are counted", async () => {
  await echo();
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  const c = await open(port);
  c.write("hello");
  expect(await read(c, 5)).toBe("hello");
  expect(stats()).toMatchObject({ connections: 1, active: 1 });
  expect(stats().clients[0]).toMatchObject({ endedAt: null, bytesIn: 5, bytesOut: 5 });
  c.destroy();
  await until(() => stats().active === 0, "the connection to end");
  expect(stats()).toMatchObject({ connections: 1, bytesIn: 5, bytesOut: 5, errors: 0, refused: 0 });
  expect(stats().lastAccessAt).not.toBeNull();
  expect(stats().clients[0]!.from).toMatch(/^127\.0\.0\.1:\d+$/);
  expect(stats().clients[0]!.endedAt).not.toBeNull();
  expect(changes).toBeGreaterThan(0);
});

test("a slow reader on a large transfer still receives every byte (backpressure)", async () => {
  const total = 8 * 1024 * 1024;
  await listenOn(createServer((s) => { s.on("error", () => {}); s.end(Buffer.alloc(total, 1)); }), sock);
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  const c = await open(port);
  c.pause();
  await Bun.sleep(150); // the client reads nothing while the upstream fills every buffer
  let got = 0;
  c.on("data", (d) => { got += d.length; });
  c.resume();
  await new Promise((r) => c.once("end", r));
  expect(got).toBe(total);
  await until(() => stats().active === 0, "the connection to end");
  expect(stats()).toMatchObject({ bytesOut: total, errors: 0 });
});

test("a half-closed client still gets the answer; the end is passed on both ways", async () => {
  await listenOn(createServer({ allowHalfOpen: true }, (s) => {
    let got = "";
    s.on("error", () => {});
    s.on("data", (d) => { got += d; });
    s.on("end", () => s.end(`got:${got}`));
  }), sock);
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  const c = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
  clients.push(c);
  c.on("error", () => {});
  let answer = "";
  c.on("data", (d) => { answer += d; });
  await new Promise((r) => c.once("connect", r));
  c.end("ping");
  await new Promise((r) => c.once("end", r));
  expect(answer).toBe("got:ping");
  await until(() => stats().active === 0, "the connection to end");
  expect(stats().errors).toBe(0);
});

test("an upstream reset mid-stream is counted as an error and leaves no open connection", async () => {
  await listenOn(createServer((s) => { s.on("error", () => {}); s.write("part"); s.once("data", () => s.destroy()); }), sock);
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  const c = await open(port);
  c.resume(); // without a reader the client never sees the end
  c.write(Buffer.alloc(256 * 1024, 2));
  await new Promise((r) => c.once("close", r));
  await until(() => stats().active === 0, "the connection to end");
  expect(stats().clients[0]!.endedAt).not.toBeNull();
  expect(stats().connections).toBe(1);
  expect(proxies.view(KEY)!.stats.active).toBe(0);
  expect(stats().errors).toBe(1);
});

test("retryPort binds a blocked forward at once, without waiting for the timer", async () => {
  const blocker = createServer();
  const port = (await listenOn(blocker, 0, "127.0.0.1"))!;
  proxies.sync(row(port));
  await until(() => proxies.view(KEY)?.blocked === "port-in-use", "the busy verdict");
  await new Promise((r) => blocker.close(r));
  proxies.retryPort(port);
  await until(() => proxies.view(KEY)?.blocked === null, "the immediate retry to bind");
  await echo();
  const c = await open(port);
  c.write("ok");
  expect(await read(c, 2)).toBe("ok");
});

test("with the socket missing a client is closed at once and counted as a tunnel-down error", async () => {
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  const c = await open(port);
  await new Promise((r) => c.once("close", r));
  await until(() => stats().active === 0, "the connection to end");
  expect(stats()).toMatchObject({ connections: 1, errors: 1, lastError: TUNNEL_DOWN });
  expect(stats().clients[0]!.error).toBe(TUNNEL_DOWN);
});

test("only RECENT_CLIENTS closed connections are kept, newest first", async () => {
  await echo();
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  for (let i = 0; i < RECENT_CLIENTS + 3; i++) { const c = await open(port); c.destroy(); await until(() => stats().connections === i + 1 && stats().active === 0, "a connection to end"); }
  expect(stats().clients).toHaveLength(RECENT_CLIENTS);
  expect(stats().connections).toBe(RECENT_CLIENTS + 3);
});

test("the 129th open connection is closed and counted as refused", async () => {
  await echo();
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  for (let i = 0; i < MAX_ACTIVE_PER_FORWARD; i++) await open(port);
  await until(() => stats().active === MAX_ACTIVE_PER_FORWARD, "128 open connections");
  const extra = await open(port);
  await new Promise((r) => extra.once("close", r));
  expect(stats()).toMatchObject({ active: MAX_ACTIVE_PER_FORWARD, refused: 1 });
  expect(stats().clients.length).toBeLessThanOrEqual(RECENT_CLIENTS);
});

test("pausing closes the listener and drops open connections; resuming listens again; stats are kept", async () => {
  await echo();
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  const c = await open(port);
  await until(() => stats().active === 1, "the connection");
  proxies.sync(row(port, true));
  await new Promise((r) => c.once("close", r));
  await Bun.sleep(30);
  await expect(open(port)).rejects.toThrow();
  expect(stats()).toMatchObject({ connections: 1, active: 0 });
  proxies.sync(row(port, false));
  await Bun.sleep(30);
  const again = await open(port);
  again.write("x");
  expect(await read(again, 1)).toBe("x");
  expect(stats().connections).toBe(2);
});

test("a forward gone from the rows is closed and forgotten", async () => {
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  proxies.sync([]);
  expect(proxies.view(KEY)).toBeUndefined();
  await Bun.sleep(30);
  await expect(open(port)).rejects.toThrow();
});

test("a busy laptop port is reported with a suggestion and retried on the timer until it is free", async () => {
  const blocker = createServer();
  const port = (await listenOn(blocker, 0, "127.0.0.1"))!;
  proxies.sync(row(port));
  await until(() => proxies.view(KEY)?.blocked === "port-in-use" && proxies.view(KEY)?.suggested === port + 1, "the busy verdict");
  expect(proxies.view(KEY)!.nextRetryAt).not.toBeNull();
  await new Promise((r) => blocker.close(r));
  timers.at(-1)!.fn();
  await until(() => proxies.view(KEY)?.blocked === null, "the retry to bind");
  await echo();
  const c = await open(port);
  c.write("ok");
  expect(await read(c, 2)).toBe("ok");
});

test("the proxy also listens on ::1 when there is one, and still runs on 127.0.0.1 alone when ::1 is taken", async () => {
  await echo();
  const port = await freePort();
  const taken = createServer();
  const hasV6 = (await listenOn(taken, port, "::1")) !== null;
  proxies.sync(row(port));
  await Bun.sleep(50);
  const c = await open(port);
  c.write("v4");
  expect(await read(c, 2)).toBe("v4");
  if (!hasV6) return; // this machine has no ::1: nothing more to check
  expect(logs.some((l) => l.includes("using 127.0.0.1 only"))).toBe(true);
  expect(proxies.view(KEY)!.blocked).toBeNull();
  await new Promise((r) => taken.close(r));
  proxies.sync(row(port, true));
  await Bun.sleep(30);
  proxies.sync(row(port, false));
  await Bun.sleep(50);
  const c6 = await open(port, "::1");
  c6.write("v6");
  expect(await read(c6, 2)).toBe("v6");
});

test("stats are pushed every STATS_PUSH_MS only while a connection is open", async () => {
  await echo();
  const port = await freePort();
  proxies.sync(row(port));
  await Bun.sleep(30);
  expect(timers.filter((t) => t.ms === STATS_PUSH_MS)).toHaveLength(0);
  const c = await open(port);
  await until(() => stats().active === 1, "the connection");
  const before = changes;
  timers.find((t) => t.ms === STATS_PUSH_MS)!.fn();
  expect(changes).toBe(before + 1);
  expect(timers.filter((t) => t.ms === STATS_PUSH_MS)).toHaveLength(1); // still open: rearmed
  c.destroy();
  await until(() => stats().active === 0, "the connection to end");
  timers.find((t) => t.ms === STATS_PUSH_MS)!.fn();
  expect(timers.filter((t) => t.ms === STATS_PUSH_MS)).toHaveLength(0);
});
