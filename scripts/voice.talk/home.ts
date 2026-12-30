// A copy of the app for the trial: its own home, its own chats, its own port. It never touches the app that runs on 5757.
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PROBE, readLog, shimText, type LogLine } from "./claude.ts";
import { DEV_POLICY_ENV } from "../../src/policy/policy.hook.ts";
import { QUICK_SYSTEM } from "../../src/voice/quick.words.ts";

export const PORT = 5897;
const ROOT = join(import.meta.dir, "..", "..");
const URL_ = `http://127.0.0.1:${PORT}`;
const START_MS = 60_000;
/** A login of the session that starts the trial must not reach the copy, as the app itself never takes one over. */
const PRIVATE = /^(ANTHROPIC|CLAUDE|AWS|GOOGLE|OPENAI)/;

export interface Copy { dir: string; home: string; app: string; work: string; log: string; shim: string; env: Record<string, string> }

export const publicEnv = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && !PRIVATE.test(e[0])));

export async function run(cmd: string[], env = publicEnv(process.env), ms = 60_000): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe", env, timeout: ms });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out, err };
}

export async function makeCopy(dir: string): Promise<Copy> {
  const home = join(dir, "home"), app = join(home, ".claude-manager"), work = join(home, "proyek"), log = join(dir, "prompts.jsonl"), shim = join(dir, "claude");
  for (const d of [app, work, join(home, ".claude"), join(app, "speech", "local")]) mkdirSync(d, { recursive: true });
  const files = join(app, "speech", "local", "files");
  if (!existsSync(files)) {
    const cp = await run(["cp", "-Rc", join(homedir(), ".claude-manager", "speech", "local", "files"), files]);
    if (cp.code) throw new Error(`the speech files could not be copied: ${cp.err.trim()}`);
  }
  // Moving the Mac by voice stays off: a sentence of the trial must never do something on this computer.
  writeFileSync(join(app, "config.json"), JSON.stringify({ ownerLanguage: "Indonesian", voice: { voice: "F2" }, autoUpdate: false, desktop: { enabled: false }, dashboardPort: PORT }));
  const real = Bun.which("claude");
  if (!real) throw new Error("there is no claude on the PATH");
  writeFileSync(shim, shimText({ marker: QUICK_SYSTEM.split(" ").slice(0, 9).join(" "), realClaude: real, realHome: homedir(), log }));
  chmodSync(shim, 0o755);
  writeFileSync(log, "");
  const env = { ...publicEnv(process.env), HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_MANAGER_HOME: app, CLAUDE_MANAGER_CLAUDE_BIN: shim, [DEV_POLICY_ENV]: "1" };
  return { dir, home, app, work, log, shim, env };
}

/** Why the real small model cannot judge here, or null. Asked the way the app asks it: through the shim, with no login from outside. */
export async function modelTrouble(copy: Copy): Promise<string | null> {
  const r = await run([copy.shim, "-p", "--model", "claude-sonnet-5-5", "--effort", "low", "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config", "--tools", "", "--system-prompt", `${QUICK_SYSTEM}`, "Balas dengan kata: siap"], copy.env, 40_000);
  return r.code === 0 && r.out.trim() ? null : (r.out.trim() || r.err.trim() || `claude ended with code ${r.code}`).slice(0, 160);
}

export const logLines = (copy: Copy): LogLine[] => readLog(readFileSync(copy.log, "utf8"));

export interface App { url: string; managerId: string; probe(): Promise<boolean>; stop(): Promise<string[]> }

/** Every process under `roots`, themselves included. */
async function family(roots: number[]): Promise<number[]> {
  const rows = (await run(["ps", "-axo", "pid=,ppid="])).out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number) as [number, number]);
  const all = new Set(roots);
  for (let n = 0; n !== all.size; ) {
    n = all.size;
    for (const [pid, parent] of rows) if (all.has(parent)) all.add(pid);
  }
  return [...all].filter((p) => rows.some(([pid]) => pid === p));
}

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function startApp(copy: Copy): Promise<App> {
  if (await fetch(URL_).then(() => true, () => false)) throw new Error(`port ${PORT} is taken; the trial starts its own copy there`);
  const out = openSync(join(copy.dir, "dashboard.log"), "w");
  const child = Bun.spawn([process.execPath, "src/cli.ts", "dashboard", "--port", String(PORT)], { cwd: ROOT, env: copy.env, stdin: "ignore", stdout: out, stderr: out });
  const hostPid = (): number[] => {
    const file = [join(copy.app, "host", "host.pid"), join(copy.app, "host.pid")].find((f) => existsSync(f));
    const pid = file ? Number.parseInt(readFileSync(file, "utf8").replace(/\D*(\d+)[\s\S]*/, "$1"), 10) : Number.NaN;
    return Number.isInteger(pid) && pid > 1 ? [pid] : [];
  };
  const stop = async (): Promise<string[]> => {
    const all = await family([child.pid, ...hostPid()]);
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      for (const pid of all) try { process.kill(pid, signal); } catch { /* it is gone */ }
      for (let i = 0; i < 50 && all.some(alive); i++) await Bun.sleep(100);
    }
    return all.filter(alive).map(String);
  };
  try {
    const until = Date.now() + START_MS;
    let session: Response | null = null;
    while (!session?.ok) {
      if (child.exitCode !== null || Date.now() > until) throw new Error(`the dashboard did not start, see ${join(copy.dir, "dashboard.log")}`);
      await Bun.sleep(200);
      session = await fetch(`${URL_}/api/session`).catch(() => null);
    }
    const { token } = (await session.json()) as { token: string };
    const post = async (path: string, body: object): Promise<Record<string, unknown>> => {
      const r = await fetch(URL_ + path, { method: "POST", headers: { "Content-Type": "application/json", "X-CM-Token": token, Origin: URL_ }, body: JSON.stringify(body) });
      const text = await r.text();
      if (!r.ok) throw new Error(`${path}: ${r.status} ${text.slice(0, 300)}`);
      return JSON.parse(text) as Record<string, unknown>;
    };
    await post("/api/managers/host", {});
    const made = await post("/api/managers", { cwd: copy.work, confirmNew: true });
    const managerId = String(made.managerId ?? made.id ?? (made.manager as { managerId?: string } | undefined)?.managerId);
    await post(`/api/managers/${managerId}/callname`, { name: "Amel" });
    let probes = 0;
    return {
      url: `${URL_}/#/workspace?chat=${managerId}`,
      managerId,
      async probe() {
        const mark = `${PROBE} ${++probes}`;
        await post(`/api/managers/${managerId}/messages`, { text: mark, uuid: crypto.randomUUID() });
        for (let i = 0; i < 100; i++) {
          if (logLines(copy).some((l) => l.kind === "prompt" && l.text.includes(mark))) return true;
          await Bun.sleep(100);
        }
        return false;
      },
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
