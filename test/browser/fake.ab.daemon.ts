// The fake agent-browser's per-session daemon: a control HTTP server and the stream WebSocket, like the real one
// (streaming docs: frames carry a monotonic seq; `?pacing=ack&maxFps=N` on the URL or a `config` message; with ack
// pacing one frame is in flight and newer ones replace it; `url` and `tabs` messages). Shared state helpers live here too.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// 8x8 mid-gray baseline JPEG (its quantization table is 64 ones), so frames decode as real images.
export const TINY_JPEG = Buffer.from(`/9j/2wBDAAEB${"AQEB".repeat(19)}AQH/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z`, "base64");

export type Knobs = {
  frameMs?: number; // 0 = only on demand (POST /frame); default 100
  frameBytes?: number; // pad each JPEG with zero bytes up to this size (big frames for backpressure tests)
  refuseForeignOrigin?: boolean; // default true, like the real stream: 403 an upgrade whose Origin is not its own loopback origin; false accepts any
  slowConsumerMs?: number; // delay before each received input message is recorded
  navMs?: number; // delay of each open/back/forward/reload (a slow page)
  navFail?: string; // back/forward/reload fail with this message
};
export type SessionState = { id: string; pid: number; ctl: number; streamPort: number | null; url: string; profile: string | null; headed: boolean; executablePath: string | null; args: string[]; createdAt: number };

export const stateDir = () => process.env.FAKE_AB_DIR ?? (() => { throw new Error("FAKE_AB_DIR is not set"); })();
export const sdir = () => join(stateDir(), "sessions");
export const sfile = (id: string) => join(sdir(), `${id}.json`);
// Fake of ~/.agent-browser: <session>.pid/.stream while running; .lock/.target are left behind after close, as the real one does.
export const homeDir = (state: string) => join(state, "home", ".agent-browser");
/** Writes JSON via <path>.<pid>.tmp and a rename, so a concurrent reader (another fake CLI process) never sees a half-written file. */
export function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}
export const readJson = <T>(p: string, d: T): T => (existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : d);
export const knobs = (): Knobs => readJson<Knobs>(join(stateDir(), "knobs.json"), {});

const STATUS = { type: "status", connected: true, screencasting: true, viewportWidth: 1280, viewportHeight: 720 };
const MS_PER_S = 1000;
const frameData = () => {
  const pad = knobs().frameBytes ?? 0;
  return (pad > TINY_JPEG.length ? Buffer.concat([TINY_JPEG, Buffer.alloc(pad - TINY_JPEG.length)]) : TINY_JPEG).toString("base64");
};

/** One stream client: its pacing (from the URL or a config message) and what is in flight. */
type Client = { send(m: string): unknown; ack: boolean; maxFps: number; inFlight: number | null; pending: boolean; lastAt: number; timer: ReturnType<typeof setTimeout> | null };
const numParam = (v: string | null) => (v !== null && /^\d+$/.test(v) ? Number(v) : null);

export async function daemon(id: string, init: Omit<SessionState, "pid" | "ctl" | "streamPort">) {
  const clients = new Set<Client>();
  let stream: ReturnType<typeof Bun.serve<Client>> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let seq = 0;
  let latest = "";
  const home = homeDir(stateDir());
  const save = () => {
    writeJsonAtomic(sfile(id), { ...init, pid: process.pid, ctl: control.port, streamPort: stream?.port ?? null });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, `${id}.pid`), String(process.pid));
    if (stream) writeFileSync(join(home, `${id}.stream`), String(stream.port)); else rmSync(join(home, `${id}.stream`), { force: true });
  };
  const log = (file: string, o: unknown) => appendFileSync(join(sdir(), `${id}.${file}.jsonl`), `${JSON.stringify(o)}\n`);
  const tabs = () => JSON.stringify({ type: "tabs", tabs: [{ tabId: "t1", targetId: "FAKE1", title: "test page", type: "page", url: init.url, active: true }] });
  // Latest-first: a client that waits for an ack or its rate gets the newest frame once it may, never a backlog.
  const offer = (c: Client) => {
    if (c.ack && c.inFlight !== null) return void (c.pending = true);
    const wait = c.maxFps > 0 ? c.lastAt + MS_PER_S / c.maxFps - Date.now() : 0;
    if (wait > 0) return void (c.timer ??= setTimeout(() => ((c.timer = null), offer(c)), wait));
    c.pending = false;
    c.lastAt = Date.now();
    if (c.ack) c.inFlight = seq;
    c.send(latest);
  };
  const next = () => void (latest = JSON.stringify({ type: "frame", seq: ++seq, data: frameData() }));
  const broadcast = () => {
    next();
    for (const c of clients) offer(c);
  };
  const send = (m: string) => { for (const c of clients) c.send(m); };
  const stopStream = () => { if (timer) clearInterval(timer); timer = null; clients.clear(); stream?.stop(true); stream = null; save(); };
  const onClientMessage = (c: Client, raw: string) => {
    const m = JSON.parse(raw) as { type?: string; seq?: number; pacing?: string; maxFps?: number };
    if (m.type === "ack") {
      log("control", m);
      if (c.inFlight !== null && (m.seq ?? 0) >= c.inFlight) c.inFlight = null;
      if (c.pending) offer(c);
      return true;
    }
    if (m.type === "config") {
      log("control", m);
      if (m.pacing) c.ack = m.pacing === "ack";
      if (typeof m.maxFps === "number") c.maxFps = m.maxFps;
      return true;
    }
    return false;
  };
  const startStream = () => {
    if (stream) return;
    stream = Bun.serve<Client>({
      port: 0, hostname: "127.0.0.1",
      fetch(req, srv) {
        const origin = req.headers.get("origin");
        if (origin) log("origins", { origin });
        const own = origin === `http://127.0.0.1:${stream?.port}` || origin === `http://localhost:${stream?.port}`;
        if (origin && !own && (knobs().refuseForeignOrigin ?? true)) return new Response("foreign origin", { status: 403 });
        const q = new URL(req.url).searchParams;
        if (q.size) log("control", { type: "query", pacing: q.get("pacing"), maxFps: numParam(q.get("maxFps")) });
        const c: Client = { send: () => 0, ack: q.get("pacing") === "ack", maxFps: numParam(q.get("maxFps")) ?? 0, inFlight: null, pending: false, lastAt: 0, timer: null };
        return srv.upgrade(req, { data: c }) ? undefined : new Response("ws only", { status: 426 });
      },
      websocket: {
        open(ws) {
          ws.data.send = (m) => ws.send(m);
          clients.add(ws.data);
          ws.send(JSON.stringify(STATUS));
          ws.send(tabs());
          next(); // the opening frame, to this client only
          offer(ws.data);
        },
        close(ws) { clients.delete(ws.data); if (ws.data.timer) clearTimeout(ws.data.timer); },
        async message(ws, m) {
          if (onClientMessage(ws.data, String(m))) return;
          const delay = knobs().slowConsumerMs ?? 0;
          if (delay) await Bun.sleep(delay);
          appendFileSync(join(sdir(), `${id}.input.jsonl`), `${String(m)}\n`);
        },
      },
    });
    const ms = knobs().frameMs ?? 100;
    if (ms > 0) timer = setInterval(broadcast, ms);
    save();
  };
  const control = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch(req) {
      const u = new URL(req.url);
      const p = u.pathname;
      if (p === "/enable") startStream();
      else if (p === "/disable") stopStream();
      else if (p === "/frame") broadcast();
      else if (p === "/url") {
        // A navigation (the CLI's `open`): the stream says where the page is now, as url and tabs messages.
        init.url = u.searchParams.get("u") ?? init.url;
        save();
        send(JSON.stringify({ type: "url", url: init.url, timestamp: Date.now() }));
        send(tabs());
      } else if (p === "/crash") process.exit(137);
      else if (p === "/stall") {
        // Block the whole daemon event loop: it neither reads nor sends, so clients' socket buffers fill (a real slow reader).
        const ms = Number(u.searchParams.get("ms") ?? 0);
        setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), 20);
      } else if (p === "/close") {
        stopStream();
        rmSync(sfile(id), { force: true });
        rmSync(join(home, `${id}.pid`), { force: true });
        for (const ext of ["lock", "target"]) writeFileSync(join(home, `${id}.${ext}`), "");
        setTimeout(() => process.exit(0), 10);
      }
      return Response.json({ enabled: !!stream, port: stream?.port ?? null, clients: clients.size });
    },
  });
  startStream(); // the real daemon streams from launch, before any `stream enable`
  save();
  // The daemon outlives its CLI by design, so a test that forgets it must not leave it running: it exits once its state
  // dir is gone or the test process that started the run (CLAUDE_MANAGER_TEST_PID, set by useTempHome) is gone.
  appendFileSync(join(stateDir(), PIDS_FILE), `${process.pid}\n`);
  const testPid = Number(process.env.CLAUDE_MANAGER_TEST_PID ?? 0);
  setInterval(() => {
    if (!existsSync(stateDir()) || (testPid > 0 && !pidAlive(testPid))) process.exit(0);
  }, WATCHDOG_MS); // also keeps the daemon alive
}

/** Every daemon pid ever started under a state dir (one per line), so a test can stop one that /close already unlisted. */
export const PIDS_FILE = "daemons.pids";
const WATCHDOG_MS = 500;
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
