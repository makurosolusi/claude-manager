// A terminal that prints without end (docs/plans/terminal-flood-t2598.md): the dashboard's real server and hub, a real PTY and a real WebSocket.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import type { Server } from "bun";
import { PTY_SCROLLBACK_BYTES } from "../src/host/pty.process.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { serveDashboard } from "../src/server/dashboard.serve.ts";
import { createManagersHub, type ManagersHub } from "../src/server/managers.ws.ts";
import type { TermWs } from "../src/server/managers.term.ts";
import type { ServerFrame } from "../src/server/managers.types.ts";
import { CAUGHT_UP_BYTES, createShellFrames, MAX_UNDRAWN_BYTES } from "../src/server/workspace.shells.frames.ts";
import { createShellRegistry, shells, type ShellPty } from "../src/server/workspace.shells.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
// test-only values
const TOKEN = "t".repeat(64);
const PROMPT = "ready> ";
const STEP = 32 * 1024;
const b64 = (s: string) => Buffer.from(s).toString("base64");
const savedShell = process.env.SHELL;
beforeAll(() => { process.env.SHELL = "/bin/sh"; });
afterAll(() => { if (savedShell === undefined) delete process.env.SHELL; else process.env.SHELL = savedShell; });

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

async function until(ok: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

function serve(): number {
  let hub!: ManagersHub;
  const nothing = { message() {} } as never; // the other socket kind, so frames go through the dashboard's shared handler
  const server = serveDashboard({
    hostname: "127.0.0.1", port: 0, live: nothing,
    fetch: (r, s) => hub.upgrade(r, s) as undefined,
    websocket: { open: (ws) => hub.websocket.open!(ws), message: (ws, m) => hub.websocket.message!(ws, m), drain: (ws) => hub.websocket.drain!(ws), close: (ws, c, r) => hub.websocket.close!(ws, c, r) },
  });
  const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", server.port!);
  hub = createManagersHub({ readOnly: false, token: TOKEN, access }, server.port!, { resolveRoot: () => realpathSync(ctx.home), subscribe: (() => () => {}) as never });
  cleanups.push(() => server.stop(true), () => hub.stop(), () => shells.stopAll());
  return server.port!;
}

/** A page: draws what it gets at `mbs` MB/s, one piece after the other as xterm does, and reports it. */
class Page {
  frames: Record<string, any>[] = [];
  code: number | null = null;
  worst = 0;
  paused = false;
  readonly shells = new Map<string, { text: string; queue: { data: Buffer; fresh: boolean }[]; undrawn: number; collected: number; pictures: number; pieces: number }>();
  private readonly ws: WebSocket;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(port: number, private readonly o: { mbs: number; acks?: boolean; reports?: boolean }) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/api/managers/ws`, { headers: { origin: `http://127.0.0.1:${port}` } } as never);
    this.ws.onopen = () => { this.send({ type: "hello", token: TOKEN }); this.send({ type: "fsub", root: "p" }); };
    this.ws.onclose = (e) => (this.code = e.code);
    this.ws.onmessage = (e) => this.got(JSON.parse(String(e.data)));
    let last = performance.now();
    this.timer = setInterval(() => { const now = performance.now(); this.draw((now - last) * o.mbs * 1000); last = now; }, 4);
    cleanups.push(() => this.close());
  }
  close() { clearInterval(this.timer); this.ws.close(); }
  send(f: object) { this.ws.send(JSON.stringify(f)); }
  type(id: string, s: string) { this.send({ type: "shin", id, data: b64(s) }); }
  of(id: string) { return this.shells.get(id)!; }
  async watch(id: string) {
    await until(() => this.frames.some((f) => f.type === "ready"), "ready");
    this.shells.set(id, { text: "", queue: [], undrawn: 0, collected: 0, pictures: 0, pieces: 0 });
    this.send({ type: "shsub", id, ...(this.o.acks === false ? {} : { acks: true }) });
    await until(() => this.of(id).pictures > 0, "the first picture");
  }
  private got(f: Record<string, any>) {
    if (f.type !== "sh.data" && f.type !== "sh.snapshot") return void this.frames.push(f);
    const s = this.of(f.id);
    const data = Buffer.from(f.data, "base64");
    s.queue.push({ data, fresh: f.type === "sh.snapshot" });
    f.type === "sh.snapshot" ? s.pictures++ : s.pieces++;
    s.undrawn += data.length;
    this.worst = Math.max(this.worst, s.undrawn);
  }
  private draw(budget: number) {
    if (this.paused) return;
    for (const [id, s] of this.shells) {
      for (let left = budget; left > 0 && s.queue.length; ) {
        const { data, fresh } = s.queue.shift()!;
        s.text = ((fresh ? "" : s.text) + data.toString()).slice(-400);
        s.undrawn -= data.length;
        s.collected += data.length;
        left -= data.length;
      }
      if (this.o.reports === false || s.collected < STEP) continue;
      this.send({ type: "shack", id, bytes: s.collected });
      s.collected = 0;
    }
  }
}
/** A shell with a prompt the tests know; the login files of this machine set another. */
function start(): string {
  const { id } = shells.start(realpathSync(ctx.home));
  shells.write(id, Buffer.from(`PS1='${PROMPT}'\n`));
  return id;
}

/** The page as it was, on a thread of its own: no `acks`, and 2 s of drawing in one go. */
const STUCK_PAGE = `onmessage = ({ data: { port, id, token } }) => {
  const ws = new WebSocket("ws://127.0.0.1:" + port + "/api/managers/ws", { headers: { origin: "http://127.0.0.1:" + port } });
  const say = (f) => ws.send(JSON.stringify(f));
  let pieces = 0;
  ws.onopen = () => { say({ type: "hello", token }); say({ type: "fsub", root: "p" }); say({ type: "shsub", id }); say({ type: "shin", id, data: btoa("yes\\n") }); };
  ws.onclose = (e) => postMessage({ code: e.code });
  ws.onmessage = (e) => {
    if (JSON.parse(e.data).type !== "sh.data" || ++pieces !== 200) return;
    for (const end = performance.now() + 2000; performance.now() < end; );
    say({ type: "shin", id, data: btoa("\\x03") });
    postMessage({ pressedAt: ws.readyState });
  };
};`;

describe("a terminal that prints without end", () => {
  test("a page that reports what it drew keeps its connection, gets its other frames, and is never owed more than a window and a picture", async () => {
    const page = new Page(serve(), { mbs: 10 });
    const id = start();
    await page.watch(id);
    page.type(id, "yes\n");
    const pongs = () => page.frames.filter((f) => f.type === "pong").length;
    for (let i = 0; i < 25; i++) { page.send({ type: "ping" }); await Bun.sleep(200); }
    expect(page.code).toBeNull();
    expect(pongs()).toBeGreaterThanOrEqual(24);
    expect(page.of(id).pictures).toBeGreaterThan(3); // it was skipped, and caught up
    expect(page.of(id).pieces).toBeGreaterThan(100); // live in between
    expect(page.worst).toBeLessThanOrEqual(MAX_UNDRAWN_BYTES + PTY_SCROLLBACK_BYTES + 1024);
  }, 15_000);

  test("one Ctrl+C stops it: the prompt is there within a second, five times out of five", async () => {
    const page = new Page(serve(), { mbs: 10 });
    const id = start();
    await page.watch(id);
    const took: number[] = [];
    for (let i = 0; i < 5; i++) {
      page.type(id, "yes\n");
      await until(() => /^[y\r\n]+$/.test(page.of(id).text), "the flood");
      await Bun.sleep(400);
      const at = performance.now();
      page.type(id, "\x03");
      await until(() => page.of(id).text.endsWith(PROMPT), "the prompt", 3000);
      took.push(performance.now() - at);
    }
    expect(Math.max(...took)).toBeLessThan(1000);
    expect(page.code).toBeNull();
  }, 20_000);

  test("why Ctrl+C was lost: a page that does not report is cut off, and what it sends before it notices reaches no program", async () => {
    const port = serve();
    const id = start();
    const worker = new Worker(URL.createObjectURL(new Blob([STUCK_PAGE])));
    cleanups.push(() => worker.terminate());
    const said: Record<string, any>[] = [];
    worker.onmessage = (e) => said.push(e.data);
    worker.postMessage({ port, id, token: TOKEN });
    await until(() => said.some((m) => "pressedAt" in m), "the key", 8000);
    await until(() => said.some((m) => "code" in m), "the close", 8000);
    expect(said).toEqual([{ pressedAt: 1 }, { code: 4408 }]); // pressed on a connection that looked open
    let bytes = 0;
    const off = shells.subscribe(id, (e) => { if (e.type === "sh.data") bytes++; })!;
    await Bun.sleep(300);
    expect(bytes).toBeGreaterThan(100); // `yes` never got it
    off();
    const next = new Page(port, { mbs: 10 }); // the same byte on a connection that stands ends it
    await next.watch(id);
    next.type(id, "\x03");
    await until(() => next.of(id).text.endsWith(PROMPT), "the prompt", 1000);
  }, 20_000);

  test("a long output that ends: a slow page holds its last line and the prompt", async () => {
    const page = new Page(serve(), { mbs: 1.5 });
    const id = start();
    await page.watch(id);
    page.type(id, "seq 1 200000\n");
    await until(() => page.of(id).text.endsWith(`199999\r\n200000\r\n${PROMPT}`), "the end", 8000);
    expect(page.of(id).pictures).toBeGreaterThan(1);
  }, 15_000);

  test("a page that stands still for 3 s gets one picture, then live output again", async () => {
    const page = new Page(serve(), { mbs: 1000 });
    const id = start();
    await page.watch(id);
    page.paused = true;
    page.type(id, "seq 1 400000; sleep 3.4; echo la''ter\n");
    await Bun.sleep(3000);
    const before = page.of(id);
    expect(before.pictures).toBe(1);
    const pieces = before.pieces;
    page.paused = false;
    await until(() => page.of(id).text.includes("later"), "live output");
    expect(page.of(id).pictures).toBe(2);
    expect(page.of(id).pieces).toBeGreaterThan(pieces);
    expect([page.code, page.frames.filter((f) => /error/.test(f.type))]).toEqual([null, []]);
  }, 15_000);

  test("the shell ends while the page is behind: the exit and the last picture both arrive", async () => {
    const page = new Page(serve(), { mbs: 1000 });
    const id = start();
    await page.watch(id);
    page.paused = true;
    page.type(id, "seq 1 300000; echo by''e; exit 4\n");
    await until(() => page.frames.some((f) => f.type === "sh.exit"), "the exit", 8000);
    expect(page.frames.find((f) => f.type === "sh.exit")).toMatchObject({ id, code: 4 });
    page.paused = false;
    await until(() => page.of(id).text.includes("300000\r\nbye"), "the last picture");
  }, 15_000);

  test("two floods on one connection: it stands, and both catch up", async () => {
    const page = new Page(serve(), { mbs: 8 });
    const ids = [start(), start()];
    for (const id of ids) { await page.watch(id); page.type(id, "yes\n"); }
    await Bun.sleep(3000);
    for (const id of ids) page.type(id, "\x03");
    for (const id of ids) await until(() => page.of(id).text.endsWith(PROMPT), "the prompt", 2000);
    expect(ids.map((id) => page.of(id).pictures > 1)).toEqual([true, true]);
    expect(page.code).toBeNull();
  }, 15_000);
});

test("the dashboard's shared handler passes `drain` on to the managers' socket", async () => {
  let drained = 0;
  const server = serveDashboard({
    hostname: "127.0.0.1", port: 0, live: { message() {} } as never,
    fetch: (r, s: Server<unknown>) => (s.upgrade(r, { data: {} }) ? undefined : new Response(null, { status: 400 })),
    websocket: { open: (ws) => void ws.send("x".repeat(8 * 1024 * 1024)), message() {}, drain: () => void drained++ },
  });
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/`);
  cleanups.push(() => server.stop(true), () => ws.close());
  await until(() => drained > 0, "drain");
});

describe("the count of one page", () => {
  /** One shell whose output the test writes, one socket whose buffer it sets. */
  function setup(frame: { acks?: true } = { acks: true }) {
    const sent: ServerFrame[] = [];
    let out!: (d: Uint8Array) => void;
    let kept = Buffer.alloc(0);
    const pty = { pid: 0, onData: (cb) => ((out = cb), () => {}), onExit: () => () => {}, write: () => true, resize() {}, snapshot: () => ({ data: kept, cols: 80, rows: 24 }), stop: async () => ({}) as never } as ShellPty;
    const reg = createShellRegistry(() => pty);
    const { id } = reg.start("/p");
    let buffered = 0;
    const ws = { data: { by: "loopback", hello: true }, getBufferedAmount: () => buffered } as unknown as TermWs;
    const frames = createShellFrames({ send: (_w, f) => void sent.push(f), readOnly: false, sockets: [ws], registry: reg, resolveRoot: () => "/p", watch: (() => () => {}) as never, maxBuffered: 1000 });
    const print = (s: string) => { kept = Buffer.from(kept.toString("latin1").concat(s).slice(-1000), "latin1"); out(Buffer.from(s, "latin1")); };
    const take = () => sent.splice(0).flatMap((f) => (f.type === "sh.data" ? ["data"] : f.type === "sh.snapshot" ? [`picture ${JSON.stringify(Buffer.from(f.data, "base64").toString("latin1").slice(0, 24))}`] : f.type === "sh.size" ? [] : [f.type]));
    frames.handle(ws, { type: "fsub", root: "p" });
    frames.handle(ws, { type: "shsub", id, ...frame });
    take();
    return { id, frames, ws, print, take, ack: (bytes: unknown, of = id) => frames.handle(ws, { type: "shack", id: of, bytes } as never), buffer: (n: number) => (buffered = n) };
  }
  const BIG = "x".repeat(MAX_UNDRAWN_BYTES + 1);

  test("a report that is no count, or for a shell this page does not watch, changes nothing and is not answered", () => {
    const s = setup();
    s.print(BIG);
    s.print("more");
    expect(s.take()).toEqual(["data"]);
    for (const bad of [-1e6, 0, NaN, Infinity, "600000", null, undefined, 1e300, 0.5]) s.ack(bad);
    s.ack(BIG.length, "sh-other");
    s.ack(BIG.length, null as never);
    s.print("more");
    expect(s.take()).toEqual([]);
    s.ack(BIG.length - CAUGHT_UP_BYTES - 1); // one byte short of caught up
    expect(s.take()).toEqual([]);
    s.ack(Number.MAX_SAFE_INTEGER); // more than was sent: all of it, and no credit for later
    expect(s.take()).toEqual([expect.stringContaining("picture")]);
    s.print(BIG);
    s.print("more");
    expect(s.take()).toEqual(["data"]);
  });

  test("a full send buffer also holds output back, and drain brings the picture", () => {
    const s = setup();
    s.buffer(501);
    s.print("held");
    s.frames.catchUp(s.ws);
    expect(s.take()).toEqual([]);
    s.buffer(0);
    s.frames.catchUp(s.ws);
    s.frames.catchUp(s.ws); // once
    expect(s.take()).toEqual(['picture "held"']);
    s.print("live");
    expect(s.take()).toEqual(["data"]);
  });

  test("without `acks` everything is sent, whatever the buffer holds", () => {
    const s = setup({});
    s.buffer(1e9);
    s.print(BIG);
    s.print("\x1b[?1049h");
    s.ack(5);
    expect(s.take()).toEqual(["data", "data"]);
    s.print("y".repeat(1000)); // the switch to full screen is no longer kept
    s.frames.handle(s.ws, { type: "shsub", id: s.id });
    expect(s.take()).toEqual(["data", `picture "${"y".repeat(24)}"`]);
  });

  test("a picture says the modes whose switch the kept output lost, so vim is drawn on its own screen", () => {
    const s = setup();
    s.print("\x1b[?1049h\x1b[?1;20");
    s.print("04h\x1b[?25l"); // a switch cut in two
    s.print("z".repeat(2000));
    s.buffer(501);
    s.print("\x1b[?25h");
    s.buffer(0);
    s.frames.catchUp(s.ws);
    expect(s.take()).toEqual(["data", "data", "data", `picture ${JSON.stringify("\x1b[?1049h\x1b[?1h\x1b[?2004hzzz")}`]);
    s.print("\x1bc" + "w".repeat(1000)); // a reset ends them all
    s.take();
    s.frames.handle(s.ws, { type: "shsub", id: s.id, acks: true });
    expect(s.take()).toEqual([`picture "${"w".repeat(24)}"`]);
  });
});
