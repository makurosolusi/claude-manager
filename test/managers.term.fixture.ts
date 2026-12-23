import { expect } from "bun:test";
import type { Server } from "bun";
import { GLOBAL_FEED } from "../src/host/host.dispatch.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { serveHost, type HandlerContext, type HostHandlers } from "../src/host/host.socket.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { pair, pairCode } from "../src/server/devices.store.ts";
import { createManagersHub, type ManagersHub, type WsData } from "../src/server/managers.ws.ts";
import type { WriteSession } from "../src/server/write.guard.ts";

// test-only values
export const TOKEN = "t".repeat(64);
export const ID = "4b0cf840-1111-4222-8333-444455556666";
export const PHONE_IP = "192.168.1.30";
export const b64 = (s: string) => Buffer.from(s).toString("base64");

/** Teardown callbacks; each test file runs them from its own `afterEach`. */
export const cleanups: (() => void)[] = [];

type Call = { verb: string; args: Record<string, unknown> };
/** A host on the temp socket: term.subscribe pushes a snapshot then one chunk; input verbs are recorded. */
export function fakeHost(over: Partial<HostHandlers> = {}) {
  const st = { holder: null as unknown, termSubs: 0, closes: 0, term: [] as HandlerContext[], chat: [] as HandlerContext[], global: [] as HandlerContext[], calls: [] as Call[] };
  const keyboard = (ev: HostEvent) => [...st.term, ...st.chat].forEach((c) => c.push(ev));
  const handlers: HostHandlers = {
    subscribe: (args, ctx) => {
      // A hello'd owner tab also holds the host-wide feed (voice clips, show offers); chat counts one manager's feed only.
      (args.managerId === GLOBAL_FEED ? st.global : st.chat).push(ctx);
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

export function start(opts: { lan?: boolean; readOnly?: boolean; hub?: Parameters<typeof createManagersHub>[2] } = {}) {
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
  // The hub's cleanup resolves once the browser upstreams it closes have run their `stream disable`: await it where that matters.
  cleanups.push(() => server.stop(true), () => (hub.stop(), hub.broker.settled()));
  return port;
}

type Frame = Record<string, unknown>;
export async function client(port: number, headers: Record<string, string> = {}, token: string | null = TOKEN) {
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

export async function phone(port: number) {
  const r = await pair((await pairCode()).code, "phone", PHONE_IP);
  if (!r.ok) throw new Error(r.error);
  return { cookie: `cm_device=${r.token}`, id: r.device.id };
}

export const until =async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await Bun.sleep(20);
  expect(ok()).toBe(true);
};
