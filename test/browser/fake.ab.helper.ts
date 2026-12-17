// Test-side helpers: write the fake agent-browser into a temp dir and inspect what it recorded.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homeDir, type Knobs, type SessionState, writeJsonAtomic } from "./fake.ab";
import { PIDS_FILE } from "./fake.ab.daemon";

const FAKE_SCRIPT = join(import.meta.dir, "fake.ab.ts");

export type FakeAb = {
  install(path: string, version?: string): string; // writes another wrapper (own path, optional reported version) bound to this state dir
  bin: string; // executable path, pass as the agent-browser binary
  dir: string; // state dir (also the temp root)
  env: Record<string, string>; // env to give the CLI (FAKE_AB_DIR)
  run(args: string[], env?: Record<string, string>, stdin?: string): Promise<{ code: number; out: string; err: string }>;
  calls(): { argv: string[]; pid: number }[];
  session(id: string): SessionState | null;
  inputs(id: string): Record<string, unknown>[];
  origins(id: string): string[];
  clicks(id: string): string[];
  typed(id: string): string; // text a keyDown-per-character paste delivered; insertText/char events do nothing, as in the real stream
  wheelY(id: string): number; // sum of mouseWheel deltaY received
  homeFile(name: string): string | null; // contents of <fake ~/.agent-browser>/<name>, null if absent
  stall(id: string, ms: number): Promise<void>; // block the daemon so it neither reads nor sends for ms (slow reader)
  setKnobs(k: Knobs): void;
  streamPort(id: string): Promise<number>; // current stream port (the stream is on from launch); throws if disabled
  stopAll(): void; // SIGTERM only the daemon pids recorded in the state dir
};

const STOP_WAIT_MS = 3000;
const POLL_MS = 10;
/** True while pid's command line is one of our fake daemons of this state dir (a recorded pid can be reused by anything else). */
const isOurDaemon = (pid: number, stateDir: string) => {
  const cmd = Bun.spawnSync(["ps", "-p", String(pid), "-o", "command="], { stdout: "pipe", stderr: "ignore" }).stdout.toString();
  return cmd.includes("agent-browser") && cmd.includes("--daemon") && cmd.includes(stateDir);
};
const signal = (pid: number, sig: NodeJS.Signals, stateDir: string) => {
  if (!isOurDaemon(pid, stateDir)) return;
  try { process.kill(pid, sig); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
};
const lines = (p: string) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean) : []);

/** Writes the fake CLI wrapper into root (or a fresh temp dir) and returns helpers bound to its state dir. */
export function writeFakeAb(root = mkdtempSync(join(tmpdir(), "fake-ab-"))): FakeAb {
  const dir = join(root, "state");
  mkdirSync(join(dir, "sessions"), { recursive: true });
  const bin = join(root, "agent-browser");
  const install = (path: string, version?: string) => {
    // Bakes the state dir (and optional version) in, since Bun.spawn does not pass later process.env assignments on.
    const pin = version ? `process.env.FAKE_AB_VERSION = ${JSON.stringify(version)};\n` : "";
    writeFileSync(path, `#!${process.execPath}\n${pin}process.env.FAKE_AB_DIR ??= ${JSON.stringify(dir)};\nconst { main } = await import(${JSON.stringify(FAKE_SCRIPT)});\nawait main(process.argv.slice(2), process.argv[1]);\n`);
    chmodSync(path, 0o755);
    return path;
  };
  install(bin);
  const env = { FAKE_AB_DIR: dir };
  const sessionFile = (id: string) => join(dir, "sessions", `${id}.json`);
  const session = (id: string) => (existsSync(sessionFile(id)) ? (JSON.parse(readFileSync(sessionFile(id), "utf8")) as SessionState) : null);
  const per = (id: string, kind: string) => lines(join(dir, "sessions", `${id}.${kind}.jsonl`));
  const fake: FakeAb = {
    bin, dir, env, install,
    async run(args, extra = {}, stdin) {
      const p = Bun.spawn([bin, ...args], { env: { ...process.env, ...env, ...extra }, stdout: "pipe", stderr: "pipe", stdin: stdin === undefined ? "ignore" : new Blob([stdin]) });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return { code, out, err };
    },
    calls: () => lines(join(dir, "calls.jsonl")).map((l) => JSON.parse(l)),
    session,
    inputs: (id) => per(id, "input").map((l) => JSON.parse(l)),
    origins: (id) => per(id, "origins").map((l) => JSON.parse(l).origin as string),
    clicks: (id) => per(id, "click").map((l) => JSON.parse(l).target as string),
    typed: (id) => fake.inputs(id).filter((m) => m.type === "input_keyboard" && m.eventType === "keyDown" && typeof m.text === "string").map((m) => m.text).join(""),
    wheelY: (id) => fake.inputs(id).filter((m) => m.eventType === "mouseWheel").reduce((n, m) => n + Number(m.deltaY ?? 0), 0),
    homeFile: (name) => { const f = join(homeDir(dir), name); return existsSync(f) ? readFileSync(f, "utf8") : null; },
    async stall(id, ms) {
      const s = session(id) ?? (() => { throw new Error(`no session ${id} to stall`); })();
      await fetch(`http://127.0.0.1:${s.ctl}/stall?ms=${ms}`, { method: "POST" });
    },
    setKnobs: (k) => writeJsonAtomic(join(dir, "knobs.json"), k),
    async streamPort(id) {
      const st = JSON.parse((await fake.run(["--session", id, "stream", "status", "--json"])).out);
      if (!st.data?.port) throw new Error(`stream is off for ${id}: ${JSON.stringify(st)}`);
      return st.data.port as number;
    },
    stopAll() {
      // Every daemon this state dir ever started (a closed one is already unlisted but may still be exiting), then wait
      // until each is gone: a leak check right after the test must not see one that is merely slow to die.
      const pids = new Set(lines(join(dir, PIDS_FILE)).map(Number));
      for (const pid of pids) signal(pid, "SIGTERM", dir);
      const deadline = Date.now() + STOP_WAIT_MS;
      for (const pid of pids) {
        while (isOurDaemon(pid, dir) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, POLL_MS);
        signal(pid, "SIGKILL", dir); // still ours after the wait; signal re-checks
      }
    },
  };
  return fake;
}

export type StreamMsg = { type: string; data?: string; [k: string]: unknown };

/** Resolves with every message (parsed JSON, status first) once n "frame" messages arrived, then closes the socket. */
export function collectFrames(url: string, n: number, opts?: { headers?: Record<string, string> }): Promise<StreamMsg[]> {
  return new Promise((resolve, reject) => {
    const got: StreamMsg[] = [];
    const ws = new WebSocket(url, opts as never);
    const timer = setTimeout(() => reject(new Error(`only ${got.length}/${n} frames from ${url}`)), 5000);
    ws.onmessage = (e) => { got.push(JSON.parse(String(e.data))); if (got.filter((m) => m.type === "frame").length >= n) { clearTimeout(timer); ws.close(); resolve(got); } };
    ws.onerror = () => { clearTimeout(timer); reject(new Error(`websocket error for ${url}`)); };
  });
}
