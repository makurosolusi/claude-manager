// Who holds a terminal's size when it moves to a window: the panel's view and the window's page on one real host and PTY.
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { realpathSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { TermWs } from "../src/server/managers.term.ts";
import { createShellFrames } from "../src/server/workspace.shells.api.ts";
import { createShellRegistry } from "../src/server/workspace.shells.ts";
import { XTERM_URL } from "../src/server/xterm.asset.ts";
import { TerminalWindowShell } from "../src/web/components/terminal.window.shell.tsx";
import { ShellView } from "../src/web/components/workspace.shell.view.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { ManagersSocket, type SocketLike } from "../src/web/lib/managers.socket.ts";
import type { ShellInfo } from "../src/web/lib/workspace.shells.ts";
import { useTempHome } from "./test.home.ts";
import { installTinyDom, layout as dom, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const ctx = useTempHome();
const CELL = { width: 8, height: 16 };
const PAD = 12; // both sides of the view's padding
/** The box that makes a grid of `cols`x`rows`. */
const boxOf = (cols: number, rows: number) => ({ width: cols * CELL.width + PAD, height: rows * CELL.height + PAD });
const PANEL = { cols: 60, rows: 20 };
const WINDOW = { cols: 130, rows: 40 };

type Sent = { type: string; cols?: number; rows?: number; claim?: true };
const undo: (() => void)[] = [];
/** The box the next xterm is opened in. */
let next = PANEL;
let shellEnv: string | undefined;

beforeAll(() => {
  shellEnv = process.env.SHELL;
  process.env.SHELL = "/bin/sh";
  undo.push(installTinyDom(), stubDialog());
  const g = globalThis as Record<string, unknown>;
  const put = (name: string, value: unknown) => { const old = Object.getOwnPropertyDescriptor(g, name); Object.defineProperty(g, name, { value, configurable: true, writable: true }); undo.push(() => { if (old) Object.defineProperty(g, name, old); else delete g[name]; }); };
  put("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  put("IS_REACT_ACT_ENVIRONMENT", true);
  put("MutationObserver", class { observe() {} disconnect() {} });
  put("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  put("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  put("fetch", async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "t", readOnly: false });
    if (url === "/api/workspace/roots") return Response.json({ roots: [] });
    return Response.json({ items: [info] });
  });
  const width = dom.clientWidth;
  dom.clientWidth = () => 800;
  const create = document.createElement;
  document.createElement = ((name: string) => Object.assign(create(name), { getContext: () => null, remove() {} }, name === "span" ? { getBoundingClientRect: () => ({ width: 32 * CELL.width, height: CELL.height }) } : {})) as never;
  undo.push(() => { dom.clientWidth = width; document.createElement = create; });
  resetSession();
  mock.module(XTERM_URL, () => ({
    Terminal: class {
      cols = 80; rows = 24; options = {}; buffer = { active: { type: "normal" } };
      open(el: HTMLElement) { const box = boxOf(next.cols, next.rows); el.getBoundingClientRect = () => box as DOMRect; }
      resize(cols: number, rows: number) { this.cols = cols; this.rows = rows; }
      write(_: unknown, done?: () => void) { if (done) queueMicrotask(done); }
      focus() {} dispose() {} attachCustomKeyEventHandler() {} onData() { return { dispose() {} }; } onBinary() { return { dispose() {} }; }
      getSelection() { return ""; } reset() {} selectAll() {} clear() {} paste() {}
    },
  }));
});

let info: ShellInfo;
const roots: Root[] = [];
const sockets: ManagersSocket[] = [];
let stop = async () => {};
afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  sockets.splice(0).forEach((s) => s.close());
  await stop();
});
afterAll(() => {
  if (shellEnv === undefined) delete process.env.SHELL;
  else process.env.SHELL = shellEnv;
  resetSession();
  undo.reverse().forEach((f) => f());
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

/** One host with one running shell; `page()` is a browser page connected to it. */
function host() {
  const cwd = realpathSync(ctx.home);
  const registry = createShellRegistry();
  const conns = new Map<TermWs, (frame: object) => void>();
  const sockets_: TermWs[] = [];
  const frames = createShellFrames({ send: (ws, f) => conns.get(ws)?.(f), readOnly: false, sockets: sockets_, registry, resolveRoot: () => cwd });
  const { id } = registry.start(cwd);
  info = { id, root: "p", title: "sh", command: null, startedAt: "2026-12-31T00:00:00Z", state: "running", ports: [] };
  stop = async () => { frames.stop(); await registry.stopAll(); };

  function page() {
    const sent: Sent[] = [];
    let drop = () => {};
    const connect = (): SocketLike => {
      const ws = { data: { by: "loopback", hello: true }, getBufferedAmount: () => 0 } as unknown as TermWs;
      const leave = () => { conns.delete(ws); sockets_.splice(sockets_.indexOf(ws), 1); frames.leaveAll(ws); };
      const conn: SocketLike = {
        readyState: 1, onopen: null, onmessage: null, onclose: null,
        send: (raw: string) => {
          const frame = JSON.parse(raw);
          if (frame.type === "hello") return void conn.onmessage?.({ data: JSON.stringify({ type: "ready" }) });
          sent.push(frame);
          frames.handle(ws, frame);
        },
        close: leave,
      };
      conns.set(ws, (f) => { const data = JSON.stringify(f); queueMicrotask(() => conn.onmessage?.({ data })); });
      sockets_.push(ws);
      drop = () => { leave(); conn.onclose?.({ code: 1006 }); };
      queueMicrotask(() => conn.onopen?.({}));
      return conn;
    };
    const socket = new ManagersSocket({ url: "ws://x", createSocket: connect, getToken: async () => "t", setTimer: (fn) => setTimeout(fn, 0), random: () => 0 });
    sockets.push(socket);
    /** The frames about the size and the watch since the last call. */
    const take = () => sent.splice(0).filter((f) => ["shsub", "shunsub", "shresize"].includes(f.type)).map(({ type, cols, rows, claim }) => (type === "shresize" ? `${type} ${cols}x${rows}${claim ? " claim" : ""}` : type));
    return { socket, take, drop: () => drop() };
  }
  return { id, registry, page };
}

async function mount(node: () => React.ReactNode, box = PANEL) {
  next = box;
  const root = createRoot(tinyBox());
  roots.push(root);
  await act(async () => root.render(node()));
  await settle();
  return { root, draw: async (n: React.ReactNode) => { await act(async () => root.render(n)); await settle(); } };
}

async function panel(h: ReturnType<typeof host>) {
  const p = h.page();
  await settle();
  p.socket.fsSubscribe("p");
  p.socket.shSubscribe(h.id); // the panel's list does this, not the view
  const view = (away: boolean) => <ShellView socket={p.socket} shell={info} shown away={away} onMenu={() => {}} onSelected={() => {}} />;
  const m = await mount(() => view(false));
  return { ...p, away: (on: boolean) => m.draw(view(on)) };
}

async function windowPage(h: ReturnType<typeof host>) {
  const p = h.page();
  await settle();
  const m = await mount(() => <TerminalWindowShell socket={p.socket} address={{ root: "p", shell: h.id }} gone={null} onBack={() => {}} />, WINDOW);
  return { ...p, close: async () => { await act(async () => m.root.unmount()); p.socket.close(); await settle(); } };
}

test("the panel lets go of the size, the window takes it, and the panel takes it back after the window closed", async () => {
  const h = host();
  const p = await panel(h);
  expect(h.registry.size(h.id)).toEqual(PANEL);
  p.take();

  await p.away(true);
  expect(p.take()).toEqual(["shunsub", "shsub"]);
  const w = await windowPage(h);
  expect(h.registry.size(h.id)).toEqual(WINDOW);
  p.drop();
  await settle();
  await settle();
  expect(p.take()).toEqual(["shsub"]); // back after the drop, and no size of its own
  expect(h.registry.size(h.id)).toEqual(WINDOW);

  await w.close();
  await p.away(false);
  expect(h.registry.size(h.id)).toEqual(PANEL);
});

test("a window opened while the panel still holds the size takes it once; a later holder keeps it", async () => {
  const h = host();
  const p = await panel(h);
  const w = await windowPage(h);
  expect(w.take().filter((f) => f.endsWith("claim"))).toEqual([`shresize ${WINDOW.cols}x${WINDOW.rows} claim`]);
  expect(h.registry.size(h.id)).toEqual(WINDOW);
  p.take();
  await p.away(true);
  expect(p.take()).toEqual(["shunsub", "shsub"]);
  expect(h.registry.size(h.id)).toEqual(WINDOW);

  const other = h.page();
  await settle();
  other.socket.fsSubscribe("p");
  other.socket.shSubscribe(h.id);
  other.socket.shSend({ type: "shresize", id: h.id, cols: 70, rows: 25, claim: true });
  await settle();
  expect(w.take()).toEqual([]);
  expect(h.registry.size(h.id)).toEqual({ cols: 70, rows: 25 });
});

test("a second dashboard does not take the size by opening", async () => {
  const h = host();
  await panel(h);
  const second = await panel(h);
  expect(second.take().filter((f) => f.startsWith("shresize"))).toEqual([]);
  expect(h.registry.size(h.id)).toEqual(PANEL);
});
