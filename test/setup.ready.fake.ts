// The fake computer of the `setup ready` tests.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { liveBinPath } from "../src/install/live.binary.ts";
import { type ReadyOptions, setupReady } from "../src/setup/setup.ready.ts";
import type { ReadyDeps } from "../src/setup/setup.ready.deps.ts";
import { LAUNCHCTL_RUNNING, fakeDeps } from "./service.fake.ts";
import type { useTempHome } from "./test.home.ts";

export const PORT = 41700;
export const SERVICE_PID = 4242; // the pid LAUNCHCTL_RUNNING reports
export const HAND_PID = 999;

export interface World {
  setupOk: boolean;
  claude: string | undefined;
  installerCode: number;
  running: boolean;
  alone: boolean;
  /**
   * A registry entry besides the service's: a dashboard started by hand with its version and open terminals. With
   * `program` its pid now belongs to that other program, so nothing answers for it.
   */
  hand?: { version: string; shells: number | null; program?: string; port?: number };
  busy: Set<number>;
  serviceFails: boolean;
  silent: boolean;
  /** The version the service and a started dashboard answer with. */
  serves: string;
}

const mkdirp = (dir: string) => (mkdirSync(dir, { recursive: true }), dir);

export function seedLive(from: string, version: string) {
  mkdirp(dirname(liveBinPath()));
  copyFileSync(from, liveBinPath());
  const sha256 = new Bun.CryptoHasher("sha256").update(readFileSync(from)).digest("hex");
  writeFileSync(join(dirname(liveBinPath()), "live.json"), JSON.stringify({ version, sha256 }));
}

/** A computer made of fakes; `calls` records everything that would have changed it. */
export function world(ctx: ReturnType<typeof useTempHome>, over: Partial<World> = {}, deps: Partial<ReadyDeps> = {}) {
  const w: World = { setupOk: false, claude: "/opt/claude", installerCode: 0, running: false, alone: false, busy: new Set(), serviceFails: false, silent: false, serves: pkg.version, ...over };
  const calls: string[] = [];
  const said: string[] = [];
  const binary = join(ctx.home, "download", "claude-manager");
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, `program ${pkg.version}`);
  const { deps: service } = fakeDeps();
  service.run = async (argv) => {
    if (argv[1] === "print") return w.running ? { code: 0, stdout: LAUNCHCTL_RUNNING, stderr: "" } : { code: 113, stdout: "", stderr: "not loaded" };
    calls.push(argv[0] === "/bin/sh" ? "launchctl bootstrap" : `launchctl ${argv[1]}`); // the script that loads the job
    if (w.serviceFails) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5" };
    w.running = argv[1] !== "bootout";
    return { code: 0, stdout: "", stderr: "" };
  };
  const all: ReadyDeps = {
    binary,
    platform: "darwin",
    env: {},
    isTTY: true,
    say: (l) => void said.push(l),
    assertAwake: async () => {},
    claudeSetupOk: async () => w.setupOk,
    installSetup: async (bin) => {
      calls.push("installSetup");
      seedLive(bin, pkg.version);
      w.setupOk = true;
      return { dashboardLine: null };
    },
    findClaude: async () => w.claude,
    runInstaller: async (argv) => {
      calls.push(`installer ${argv[0]}`);
      if (w.installerCode === 0) w.claude = "/opt/claude";
      return w.installerCode;
    },
    service,
    dashboards: () => (w.hand ? [{ pid: HAND_PID, port: w.hand.port ?? PORT, startedAt: "2026-12-30T00:00:00Z", version: w.hand.version, agentSession: null }] : []),
    alive: (pid) => pid === SERVICE_PID || (pid === HAND_PID && !!w.hand),
    command: (pid) => (pid === HAND_PID && w.hand?.program) || "/home/me/.claude-manager/bin/claude-manager dashboard",
    updateHeld: async () => false,
    stop: (pid) => {
      calls.push(`stop ${pid}`);
      w.hand = undefined;
    },
    openShells: async () => w.hand!.shells,
    portFree: async (p) => !w.busy.has(p),
    probe: async (p) => {
      if (w.silent) return null;
      if (w.hand && !w.hand.program) return w.hand.version;
      return (w.running || w.alone) && !w.busy.has(p) ? w.serves : null;
    },
    startAlone: async () => {
      calls.push("startAlone");
      w.alone = true;
    },
    browse: (url) => void calls.push(`browse ${url}`),
    lastLogLine: () => "error: boom",
    waitMs: 20,
    maxWaitMs: 60,
    updateWaitMs: 30,
    pollMs: 1,
    stopWaitMs: 20,
    ...deps,
  };
  writeFileSync(join(mkdirp(ctx.app), "config.json"), JSON.stringify({ dashboardPort: PORT }));
  const run = (opts: ReadyOptions = {}) => setupReady(opts, all);
  return { w, calls, said, binary, deps: all, run };
}
