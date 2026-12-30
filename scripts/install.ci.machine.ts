// The machine install.ci.ts works on: all that is not the trial's own to decide, so that its tests can make one up.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync } from "node:fs";
import { appendFile, chmod, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import type { DashboardEntry } from "../src/server/dashboard.registry.ts";
import { DEFAULT_DASHBOARD_PORT } from "../src/server/dashboard.api.ts";

export const ROOT_DIR = join(import.meta.dir, "..");

export type Env = Record<string, string | undefined>;
/** out: both streams in the order they were written. late: ended at its limit. */
export interface Ran { code: number | null; out: string; late: boolean; ms: number }
export type Dashboard = Pick<DashboardEntry, "pid" | "port" | "startedAt" | "version">;

export interface Machine {
  env: Env;
  platform: "darwin" | "linux" | "win32";
  arch: string;
  uid: number;
  home: string;
  /** Never throws: a program that cannot be started gives code null and the reason. */
  run(cmd: string[], o: { limitMs: number; env?: Env; cwd?: string }): Promise<Ran>;
  /** Starts a program that stays. Its end is known from our own handle on it, never from its pid. */
  start(cmd: string[], o: { env: Env; cwd: string }): Promise<{ ended(): boolean; out(): Promise<string> }>;
  /** Asks the dashboard on the default port; null when nothing answers, by default within 5 s. The token stays inside. */
  api(method: "GET" | "POST", path: string, body?: unknown, limitMs?: number): Promise<{ status: number; body: unknown } | null>;
  /** The registered dashboards whose pid is alive. */
  dashboards(): Promise<Dashboard[]>;
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  append(path: string, text: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** A file or a folder with all in it; one that is not there is fine. */
  remove(path: string): Promise<void>;
  /** Leaves the first half of a file. A new file takes its place, so a copy that runs keeps its own. */
  halve(path: string): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
  say(text: string): void;
}

const API_MS = 5_000, KILL_AFTER_MS = 5_000;
/** Windows keeps the file of a program for a moment after its end. */
const REMOVE = { recursive: true, force: true, maxRetries: 10, retryDelay: 500 } as const;

/** Paths of this program on `m`, in its own way of writing them. */
export function placesOf(m: Pick<Machine, "platform" | "home">) {
  const at = (...parts: string[]) => (m.platform === "win32" ? win32 : posix).join(m.home, ...parts);
  const app = at(".claude-manager");
  return {
    at, app,
    live: at(".claude-manager", "bin", `claude-manager${m.platform === "win32" ? ".exe" : ""}`),
    /** The name on PATH; Windows has the folder of the program there instead. */
    link: m.platform === "win32" ? null : at(".local", "bin", "claude-manager"),
    log: at(".claude-manager", "logs", "daemon.log"),
    updateLog: at(".claude-manager", "logs", "update.log"),
    registry: at(".claude-manager", "run", "dashboards"),
  };
}

/** What only a job of GitHub's has in its environment; a person's terminal has none of it. */
const JOB_ONLY = /^(CI|GITHUB_.*|RUNNER_.*|ACTIONS_.*|AGENT_.*|CLAUDE.*|BUN_.*|npm_.*|SUDO_.*|INVOCATION_ID|JOURNAL_STREAM|SYSTEMD_EXEC_PID)$/i;
/** On Windows also: HOME, which a normal window lacks, and the module folders of the PowerShell 7 that started this job. */
const NOT_ON_WINDOWS = /^(HOME|PSModulePath)$/i;

/** The environment a person's own terminal has on this machine. */
export function loginEnv(m: Pick<Machine, "env" | "platform" | "uid">): Env {
  const env = Object.fromEntries(Object.entries(m.env).filter(([k]) => !JOB_ONLY.test(k) && !(m.platform === "win32" && NOT_ON_WINDOWS.test(k))));
  if (m.platform !== "linux") return env;
  const dir = `/run/user/${m.uid}`;
  return { ...env, XDG_RUNTIME_DIR: dir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${dir}/bus` };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** `work`: a folder for what must not be kept as it is (the raw words of programs). */
export function thisMachine(work: string): Machine {
  const windows = process.platform === "win32", base = `http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}`;
  const home = homedir();
  const { registry } = placesOf({ platform: process.platform as Machine["platform"], home });
  let files = 0;
  /** Into a file, not a pipe: a service that inherits a pipe keeps it open, and its reader waits forever. */
  const spawn = (cmd: string[], env: Env, cwd: string) => {
    mkdirSync(work, { recursive: true });
    const path = join(work, `out-${++files}.txt`), fd = openSync(path, "w");
    try {
      return { path, p: Bun.spawn(cmd, { cwd, env, stdin: "ignore", stdout: fd, stderr: fd, detached: !windows }) };
    } finally {
      closeSync(fd);
    }
  };
  /** With all it started: a shell that ends alone leaves its download running. */
  const kill = (p: Bun.Subprocess, signal: "SIGTERM" | "SIGKILL") => {
    if (windows) return void Bun.spawn(["taskkill.exe", "/PID", String(p.pid), "/T", "/F"], { stdio: ["ignore", "ignore", "ignore"] });
    try {
      process.kill(-p.pid, signal);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") console.log(`could not end ${p.pid}: ${errorText(e)}`);
    }
  };

  return {
    env: process.env,
    platform: process.platform as Machine["platform"],
    arch: process.arch,
    uid: process.getuid?.() ?? 0,
    home,
    async run(cmd, { limitMs, env = process.env, cwd = ROOT_DIR }) {
      const from = Date.now();
      let late = false, last: Timer | undefined;
      try {
        const { path, p } = spawn(cmd, env, cwd);
        const limit = setTimeout(() => { late = true; kill(p, "SIGTERM"); last = setTimeout(() => kill(p, "SIGKILL"), KILL_AFTER_MS); }, limitMs);
        const code = await p.exited;
        clearTimeout(limit);
        clearTimeout(last);
        return { code, late, ms: Date.now() - from, out: await Bun.file(path).text() };
      } catch (e) {
        return { code: null, late, ms: Date.now() - from, out: `${cmd[0]} could not be started: ${errorText(e)}` };
      }
    },
    async start(cmd, { env, cwd }) {
      const { path, p } = spawn(cmd, env, cwd);
      let over = false;
      void p.exited.then(() => { over = true; });
      return { ended: () => over, out: () => Bun.file(path).text() };
    },
    async api(method, path, body, limitMs = API_MS) {
      const ask = (to: string, init: RequestInit = {}) => fetch(`${base}${to}`, { ...init, signal: AbortSignal.timeout(to === path ? limitMs : API_MS) });
      try {
        const { token, ...session } = (await (await ask("/api/session")).json()) as { token?: string };
        if (path === "/api/session") return { status: 200, body: session };
        const r = await ask(path, { method, headers: { "x-cm-token": token ?? "", origin: base, ...(body !== undefined && { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json() };
      } catch {
        return null; // refused, too slow or not ours: there is no dashboard that answers
      }
    },
    async dashboards() {
      if (!existsSync(registry)) return [];
      return readdirSync(registry).filter((n) => /^\d+\.json$/.test(n)).flatMap((n) => {
        try {
          const { pid, port, startedAt, version } = JSON.parse(readFileSync(join(registry, n), "utf8")) as Dashboard;
          return alive(pid) ? [{ pid, port, startedAt, version }] : [];
        } catch (e) {
          console.log(`${n} in the list of dashboards could not be read: ${errorText(e)}`); // it ended just now, or its file is broken: not one that serves
          return [];
        }
      });
    },
    exists: async (path) => existsSync(path),
    read: async (path) => ((await Bun.file(path).exists()) ? Bun.file(path).text() : null),
    write: async (path, text) => void (await Bun.write(path, text)),
    append: (path, text) => appendFile(path, text),
    mkdir: async (path) => void mkdirSync(path, { recursive: true }),
    rename: (from, to) => rename(from, to),
    remove: (path) => rm(path, REMOVE),
    async halve(path) {
      const file = Bun.file(path), half = `${path}.half`;
      await Bun.write(half, await file.slice(0, Math.floor(file.size / 2)).arrayBuffer());
      await chmod(half, 0o755);
      await rename(half, path);
    },
    now: () => Date.now(),
    sleep: Bun.sleep,
    say: (text) => console.log(text),
  };
}
