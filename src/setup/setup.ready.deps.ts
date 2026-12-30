import { existsSync, readFileSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { browse, startDashboard } from "../commands/open.command.ts";
import { installClaudeSetup } from "../commands/install.command.ts";
import { loadConfig } from "../config/config.store.ts";
import { runningDashboard } from "../control/control.call.ts";
import { windowsPowerShellEnv } from "../machine/powershell.env.ts";
import { isCompiledBinary } from "../update/compiled.binary.ts";
import { portFree } from "../nodes/remotes.forwards.ts";
import { assertAwake } from "../policy/policy.service.ts";
import { type DashboardEntry, listDashboards } from "../server/dashboard.registry.ts";
import { defaultDeps, type ServiceDeps } from "../service/service.manager.ts";
import { serviceLogPath } from "../service/service.units.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { realPath } from "../storage/path.real.ts";
import { setupStatus } from "./setup.service.ts";
import { findClaude } from "./setup.state.ts";

/** Everything `setup ready` asks of the computer; tests pass fakes only. */
export interface ReadyDeps {
  /** This program when compiled; undefined for a source run, which has nothing to set up. */
  binary: string | undefined;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  isTTY: boolean;
  /** A progress line, before something that takes a while. */
  say: (line: string) => void;
  /** Throws while sleep mode is on. */
  assertAwake: () => Promise<void>;
  claudeSetupOk: () => Promise<boolean>;
  /** The whole install flow; `dashboardLine` is set when the dashboard restart had to wait. */
  installSetup: (binary: string) => Promise<{ dashboardLine: string | null }>;
  findClaude: () => Promise<string | undefined>;
  /** Runs Claude Code's installer with its output shown; `toStderr` keeps stdout for --json. */
  runInstaller: (argv: string[], toStderr: boolean) => Promise<number>;
  service: ServiceDeps;
  dashboards: () => DashboardEntry[];
  alive: (pid: number) => boolean;
  stop: (pid: number) => void;
  /** Terminals open in the running dashboard; null when it cannot say. */
  openShells: () => Promise<number | null>;
  portFree: (port: number) => Promise<boolean>;
  /** The version the dashboard on `port` answers with; null when nothing of ours answers. */
  probe: (port: number) => Promise<string | null>;
  /** Starts the dashboard without the service. */
  startAlone: () => Promise<void>;
  browse: (url: string) => void;
  lastLogLine: () => string | undefined;
  /** How long the dashboard gets to answer. */
  waitMs: number;
  pollMs: number;
  /** How long a dashboard gets to end after SIGTERM. */
  stopWaitMs: number;
}

const PROBE_MS = 2_000;
/** Windows starts the dashboard through PowerShell, which takes far longer on a cold machine. */
const ANSWER_WAIT_MS = { win32: 60_000, other: 20_000 };
const LOG_LINE_MAX = 200;

async function probe(port: number): Promise<string | null> {
  // Refused, timed out or not our JSON all mean the same here: no dashboard of ours answers.
  return fetch(`http://127.0.0.1:${port}/api/session`, { signal: AbortSignal.timeout(PROBE_MS) })
    .then(async (r) => ((await r.json()) as { version?: unknown }).version)
    .then((v) => (typeof v === "string" ? v : null), () => null);
}

/** Not `openShellsOf`: that answers 0 for a dashboard started by hand, the very one asked about here. */
async function openShells(): Promise<number | null> {
  const { liveApi } = await import("../control/control.call.ts");
  try {
    const { status, body } = await liveApi()("GET", "/api/managers/host/restart");
    const n = (body as { openShells?: unknown } | null)?.openShells;
    return status === 200 && typeof n === "number" ? n : null;
  } catch (err) {
    if (err instanceof CliError) return null; // it did not answer: unknown, so it is left alone
    throw new Error(`asking the dashboard for its open terminals failed: ${(err as Error).message}`, { cause: err });
  }
}

function stop(pid: number): void {
  try {
    process.kill(pid, "SIGTERM"); // Windows ends just this process, so a host it started keeps its chats
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw new Error(`stop dashboard pid ${pid}: ${(err as Error).message}`, { cause: err });
  }
}

function lastLogLine(): string | undefined {
  const path = serviceLogPath();
  if (!existsSync(path)) return undefined;
  return readFileSync(path, "utf8").split(/\r?\n/).filter((l) => l.trim()).at(-1)?.slice(0, LOG_LINE_MAX);
}

export function defaultReadyDeps(json: boolean): ReadyDeps {
  return {
    binary: isCompiledBinary() ? realPath(process.execPath) : undefined,
    platform: process.platform,
    env: process.env,
    isTTY: !!process.stdout.isTTY,
    say: (line) => (json ? console.error(line) : console.log(line)),
    assertAwake: async () => assertAwake(await loadConfig()),
    claudeSetupOk: async () => (await setupStatus({ findClaude: async () => undefined })).claudeSetup.state === "ok",
    installSetup: async (binary) => ({ dashboardLine: (await installClaudeSetup({ binary })).live?.dashboardLine ?? null }),
    findClaude: () => findClaude(),
    runInstaller: (argv, toStderr) => Bun.spawn(argv, { env: windowsPowerShellEnv(), stdio: ["inherit", toStderr ? 2 : "inherit", "inherit"] }).exited,
    service: defaultDeps(),
    dashboards: listDashboards,
    alive: pidAlive,
    stop,
    openShells,
    portFree,
    probe,
    startAlone: () => startDashboard(runningDashboard, { alone: true }),
    browse: (url) => void browse(url),
    lastLogLine,
    waitMs: process.platform === "win32" ? ANSWER_WAIT_MS.win32 : ANSWER_WAIT_MS.other,
    pollMs: 200,
    stopWaitMs: 5_000,
  };
}
