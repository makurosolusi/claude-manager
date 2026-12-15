// Fake agent-browser CLI for tests. Run via the wrapper that fake.ab.helper.ts writes; state lives in $FAKE_AB_DIR.
// Each session has a detached daemon (this script with --daemon) that hosts a control HTTP server and the stream WebSocket.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const FAKE_VERSION = "0.45.1";
// 8x8 mid-gray baseline JPEG and 8x8 PNG, so frames and screenshots decode as real images.
export const TINY_JPEG = Buffer.from("/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z", "base64");
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAD0lEQVR4nGNowAEYhpYEAILzYAGc7g8kAAAAAElFTkSuQmCC", "base64");

export type Knobs = {
  frameMs?: number; // 0 = only on demand (POST /frame); default 100
  frameBytes?: number; // pad each JPEG with zero bytes up to this size (big frames for backpressure tests)
  refuseForeignOrigin?: boolean; // default true, like the real stream: 403 an upgrade whose Origin is not its own loopback origin; false accepts any
  slowConsumerMs?: number; // delay before each received input message is recorded
};
export type SessionState = { id: string; pid: number; ctl: number; streamPort: number | null; url: string; profile: string | null; headed: boolean; executablePath: string | null; args: string[]; createdAt: number };

const stateDir = () => process.env.FAKE_AB_DIR ?? fail("FAKE_AB_DIR is not set");
const sdir = () => join(stateDir(), "sessions");
const sfile = (id: string) => join(sdir(), `${id}.json`);
// Errors print like the real CLI: JSON on stdout under --json, else "✗ msg" on stderr; exit 1.
let jsonMode = false;
const fail = (m: string): never => {
  if (jsonMode) process.stdout.write(`${JSON.stringify({ success: false, error: m })}\n`); else process.stderr.write(`✗ ${m}\n`);
  process.exit(1);
};
const ok = (data: unknown, text: string) => console.log(jsonMode ? JSON.stringify({ success: true, data }) : text);
// Fake of ~/.agent-browser: <session>.pid/.stream while running; .lock/.target are left behind after close, as the real one does.
export const homeDir = (state: string) => join(state, "home", ".agent-browser");
/** Writes JSON via <path>.<pid>.tmp and a rename, so a concurrent reader (another fake CLI process) never sees a half-written file. */
export function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}
const readJson = <T>(p: string, d: T): T => (existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as T) : d);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function knobs(): Knobs { return readJson<Knobs>(join(stateDir(), "knobs.json"), {}); }
function loadSession(id: string): SessionState | null {
  const s = readJson<SessionState | null>(sfile(id), null);
  return s && alive(s.pid) ? s : null;
}

async function ctl(id: string, path: string): Promise<any> {
  const s = loadSession(id) ?? fail(`no session ${id}`);
  const r = await fetch(`http://127.0.0.1:${s.ctl}${path}`, { method: "POST" });
  return r.json();
}

// ---- daemon ----
const STATUS = { type: "status", connected: true, screencasting: true, viewportWidth: 1280, viewportHeight: 720 };
function frame(): string {
  const pad = knobs().frameBytes ?? 0;
  const jpg = pad > TINY_JPEG.length ? Buffer.concat([TINY_JPEG, Buffer.alloc(pad - TINY_JPEG.length)]) : TINY_JPEG;
  return JSON.stringify({ type: "frame", data: jpg.toString("base64") });
}

async function daemon(id: string, init: Omit<SessionState, "pid" | "ctl" | "streamPort">) {
  const sockets = new Set<{ send(m: string): unknown }>();
  let stream: ReturnType<typeof Bun.serve> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const inputs = join(sdir(), `${id}.input.jsonl`);
  const home = homeDir(stateDir());
  const save = () => {
    writeJsonAtomic(sfile(id), { ...init, pid: process.pid, ctl: control.port, streamPort: stream?.port ?? null });
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, `${id}.pid`), String(process.pid));
    if (stream) writeFileSync(join(home, `${id}.stream`), String(stream.port)); else rmSync(join(home, `${id}.stream`), { force: true });
  };
  const log = (file: string, o: unknown) => appendFileSync(join(sdir(), `${id}.${file}.jsonl`), `${JSON.stringify(o)}\n`);
  const broadcast = () => { for (const ws of sockets) ws.send(frame()); };
  const stopStream = () => { if (timer) clearInterval(timer); timer = null; sockets.clear(); stream?.stop(true); stream = null; save(); };
  const startStream = () => {
    if (stream) return;
    stream = Bun.serve<undefined>({
      port: 0, hostname: "127.0.0.1",
      fetch(req, srv) {
        const origin = req.headers.get("origin");
        if (origin) log("origins", { origin });
        const own = origin === `http://127.0.0.1:${stream?.port}` || origin === `http://localhost:${stream?.port}`;
        if (origin && !own && (knobs().refuseForeignOrigin ?? true)) return new Response("foreign origin", { status: 403 });
        return srv.upgrade(req, { data: undefined }) ? undefined : new Response("ws only", { status: 426 });
      },
      websocket: {
        open(ws) { sockets.add(ws); ws.send(JSON.stringify(STATUS)); ws.send(frame()); },
        close(ws) { sockets.delete(ws); },
        async message(_ws, m) {
          const delay = knobs().slowConsumerMs ?? 0;
          if (delay) await Bun.sleep(delay);
          appendFileSync(inputs, `${String(m)}\n`);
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
      const p = new URL(req.url).pathname;
      if (p === "/enable") startStream();
      else if (p === "/disable") stopStream();
      else if (p === "/frame") broadcast();
      else if (p === "/crash") process.exit(137);
      else if (p === "/stall") {
        // Block the whole daemon event loop: it neither reads nor sends, so clients' socket buffers fill (a real slow reader).
        const ms = Number(new URL(req.url).searchParams.get("ms") ?? 0);
        setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), 20);
      } else if (p === "/close") {
        stopStream();
        rmSync(sfile(id), { force: true });
        rmSync(join(home, `${id}.pid`), { force: true });
        for (const ext of ["lock", "target"]) writeFileSync(join(home, `${id}.${ext}`), "");
        setTimeout(() => process.exit(0), 10);
      }
      return Response.json({ enabled: !!stream, port: stream?.port ?? null, clients: sockets.size });
    },
  });
  startStream(); // the real daemon streams from launch, before any `stream enable`
  save();
  setInterval(() => undefined, 1 << 30); // keep the daemon alive
}

// ---- cookie jar + page fetch (so a profile really keeps a login between runs) ----
async function visit(url: string, jarPath: string): Promise<{ status: number; text: string; url: string }> {
  const jar = readJson<Record<string, string>>(jarPath, {});
  let cur = url;
  for (let hop = 0; hop < 5; hop++) {
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(cur, { redirect: "manual", headers: cookie ? { cookie } : {} });
    for (const sc of res.headers.getSetCookie()) {
      const [kv = "", ...attrs] = sc.split(";");
      const [k = "", ...v] = kv.split("=");
      if (attrs.some((a) => /max-age=0/i.test(a))) delete jar[k.trim()]; else jar[k.trim()] = v.join("=");
    }
    writeFileSync(jarPath, JSON.stringify(jar));
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) { cur = new URL(loc, cur).href; continue; }
    return { status: res.status, text: await res.text(), url: cur };
  }
  return fail(`too many redirects from ${url}`);
}
const textOf = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

// ---- CLI ----
type Parsed = { session: string; profile: string | null; headed: boolean; executablePath: string | null; args: string[]; json: boolean; rest: string[] };
function parse(argv: string[]): Parsed {
  const p: Parsed = { session: "default", profile: null, headed: false, executablePath: null, args: [], json: false, rest: [] };
  const next = (i: number) => argv[i] ?? fail("missing flag value");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--session") p.session = next(++i);
    else if (a === "--profile") p.profile = next(++i);
    else if (a === "--executable-path") p.executablePath = next(++i);
    else if (a === "--args") p.args = next(++i).split("\n").filter(Boolean);
    else if (a === "--headed") p.headed = true;
    else if (a === "--json") p.json = true;
    else if (a === "--config") next(++i); // accepted and ignored; it stays in calls.jsonl
    else p.rest.push(a ?? "");
  }
  return p;
}

async function openSession(p: Parsed, url: string, script: string) {
  if (loadSession(p.session)) return;
  if (p.profile) {
    mkdirSync(p.profile, { recursive: true });
    const lock = join(p.profile, "SingletonLock");
    const holder = readJson<{ pid: number; session: string } | null>(lock, null);
    if (holder && alive(holder.pid)) fail(`Browser launch failed: Failed to create a ProcessSingleton for your profile directory (profile in use by ${holder.session}, pid ${holder.pid})`);
  }
  const init = { id: p.session, url, profile: p.profile, headed: p.headed, executablePath: p.executablePath, args: p.args, createdAt: Date.now() };
  const child = Bun.spawn([process.execPath, script, "--daemon", p.session, JSON.stringify(init)], { env: process.env, stdio: ["ignore", "ignore", "ignore"], detached: true });
  child.unref();
  for (let i = 0; i < 200 && !loadSession(p.session); i++) await Bun.sleep(25);
  const s = loadSession(p.session) ?? fail(`daemon for ${p.session} did not start`);
  if (p.profile) writeFileSync(join(p.profile, "SingletonLock"), JSON.stringify({ pid: s.pid, session: p.session }));
}

export async function main(argv = process.argv.slice(2), script = process.argv[1] ?? ""): Promise<void> {
  mkdirSync(sdir(), { recursive: true });
  if (argv[0] === "--daemon") return daemon(argv[1] ?? "", JSON.parse(argv[2] ?? "{}"));
  appendFileSync(join(stateDir(), "calls.jsonl"), `${JSON.stringify({ argv, pid: process.pid })}\n`);
  if (argv.includes("--version")) return void console.log(`agent-browser ${process.env.FAKE_AB_VERSION ?? FAKE_VERSION}`);
  const p = parse(argv);
  jsonMode = p.json;
  const [verb, ...args] = p.rest;
  const jar = (id: string, prof: string | null) => (prof ? join(prof, "fake-cookies.json") : join(sdir(), `${id}.jar.json`));
  const state = () => loadSession(p.session) ?? fail(`session ${p.session} is not running`);

  if (verb === "open") {
    const url = args[0] ?? fail("open needs a url");
    await openSession(p, url, script);
    const s = state();
    const r = await visit(url, jar(s.id, s.profile));
    writeJsonAtomic(sfile(s.id), { ...s, url: r.url });
    writeFileSync(join(sdir(), `${s.id}.page.txt`), textOf(r.text));
    console.log(`${r.status} ${r.url}`);
  } else if (verb === "snapshot") {
    state();
    console.log(readFileSync(join(sdir(), `${p.session}.page.txt`), "utf8"));
  } else if (verb === "get") {
    const s = state();
    const text = readFileSync(join(sdir(), `${s.id}.page.txt`), "utf8");
    if (args[0] === "url") ok({ url: s.url }, s.url);
    else if (args[0] === "title") ok({ title: "test page" }, "test page");
    else if (args[0] === "text") ok({ text: args[1] ? text : fail("get text requires a selector") }, text);
    else fail(`Unknown get subcommand: ${args[0]}`);
  } else if (verb === "click") { state(); appendFileSync(join(sdir(), `${p.session}.click.jsonl`), `${JSON.stringify({ target: args[0] })}\n`); }
  else if (verb === "screenshot") {
    state();
    const out = args[0] ?? join(stateDir(), `${p.session}.png`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, TINY_PNG);
    console.log(out);
  } else if (verb === "close") {
    const s = loadSession(p.session);
    if (s) await ctl(p.session, "/close");
    for (const d of [s?.profile, p.profile]) if (d) rmSync(join(d, "SingletonLock"), { force: true });
  } else if (verb === "stream") {
    const [sub] = args;
    if (sub !== "enable" && sub !== "disable" && sub !== "status") fail(`unknown stream subcommand ${sub}`);
    state();
    const r = await ctl(p.session, sub === "status" ? "/status" : `/${sub}`);
    if (sub === "disable") ok({ disabled: true }, "Stream disabled");
    else if (sub === "enable") ok({ enabled: true, port: r.port }, `Stream enabled on port ${r.port}`);
    else ok({ enabled: r.enabled, port: r.port, connected: r.clients > 0, screencasting: r.clients > 0 }, `Stream ${r.enabled ? `enabled on port ${r.port}` : "disabled"}`);
  } else if (verb === "session" && args[0] === "list") {
    const live = readdirSync(sdir()).filter((f) => /^[^.]+\.json$/.test(f)).map((f) => loadSession(f.slice(0, -5))).filter((s): s is SessionState => !!s);
    ok({ sessions: live.map((s) => s.id) }, live.map((s) => s.id).join("\n"));
  } else if (verb === "crash") {
    // The daemon exits mid-request, so the fetch is expected to reset; the session file stays stale on purpose.
    await ctl(p.session, "/crash").catch((e: Error) => void process.stderr.write(`crashed ${p.session}: ${e.message}\n`));
  }
  else fail(`Unknown command: ${verb}`);
}

if (import.meta.main) await main();
