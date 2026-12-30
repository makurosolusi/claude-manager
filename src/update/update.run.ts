import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { LaunchLeftoverError, launchOutsideJob } from "../machine/launch.win.ts";
import { SUPERVISED_ENV } from "../service/service.units.ts";
import { markDashboardUpdate } from "../server/dashboard.update.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { assertUpdatableNow, type UpdatableOpts } from "./update.helper.ts";
import { updateLockHeld, updateLockPath } from "./update.lock.ts";
import { FINAL_PHASES, type UpdateRunState, writeStateFile } from "./update.progress.ts";

// The dashboard's side of the Update button: starts the detached helper (update.helper.ts) and watches its state file.
// The helper outlives this process, so the file, not a stream from here, is what the page polls.

const POLL_MS = 500;
/** The supervisor (launchd, systemd, the Windows task) starts the dashboard again after this exit code. */
export const UPDATE_EXIT_CODE = 75;
/** Lets the last poll answer reach the page before the process goes away. */
const EXIT_DELAY_MS = 300;

export const updateStatePath = () => join(appDir(), "run", "update-run.json");
export const updateLogPath = () => join(appDir(), "logs", "update.log");

/** What `startUpdateRun` needs of the system; tests pass fakes. */
export interface RunDeps {
  installable: (opts?: UpdatableOpts) => Promise<{ ok: boolean; why?: string }>;
  /** Starts the detached helper with its output in `logPath`; returns its pid. */
  spawn: (argv: string[], logPath: string) => Promise<number>;
  /** An update from the terminal or another helper holds the update lock (a lock left by a dead process does not count). */
  lockHeld: () => Promise<boolean>;
  read: () => UpdateRunState | null;
  write: (state: UpdateRunState) => void;
  alive: (pid: number) => boolean;
  /** An OS service supervises this dashboard, so it can restart itself. */
  supervised: boolean;
  exit: (code: number) => void;
  markByHand: (hostLine: string | null) => void;
  /** Calls `fn` every `ms` until the returned function is called. */
  every: (fn: () => void, ms: number) => () => void;
  execPath: string;
}

/** Whether Update may run here now, and why not in words for the owner. */
export async function updateInstallable(opts?: UpdatableOpts): Promise<{ ok: boolean; why?: string }> {
  try {
    await assertUpdatableNow(opts);
    return { ok: true };
  } catch (err) {
    if (err instanceof CliError) return { ok: false, why: err.message };
    throw new Error(`checking whether this copy can be updated failed: ${(err as Error).message}`, { cause: err });
  }
}

function readState(): UpdateRunState | null {
  try {
    return JSON.parse(readFileSync(updateStatePath(), "utf8")) as UpdateRunState;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`reading the update state ${updateStatePath()} failed: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * The helper's environment: without the chat marker (a dashboard started from a chat would make the helper's host restart
 * go through another helper) and without the supervised marker (the helper is no supervised dashboard: with it, a
 * rollback's dashboard restart would run detached and `rolled-back` would be written before the restart happened).
 */
export function helperEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { [HOST_SESSION_ENV]: _chat, [SUPERVISED_ENV]: _supervised, ...rest } = env;
  return rest;
}

/** What `spawnHelper` needs of the system; tests pass fakes. */
export interface HelperDeps { platform: string; outsideJob: typeof launchOutsideJob; spawn: typeof Bun.spawn }
const realHelper: HelperDeps = { platform: process.platform, outsideJob: launchOutsideJob, spawn: Bun.spawn };

export async function spawnHelper(argv: string[], logPath: string, d: HelperDeps = realHelper): Promise<number> {
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  const env = helperEnv(process.env);
  if (d.platform === "win32") {
    try {
      return await d.outsideJob(argv, { cwd: process.cwd(), env, log: logPath });
    } catch (err) {
      if (err instanceof LaunchLeftoverError) throw err; // the first helper may still run: never start a second
      console.error(`dashboard: the update helper starts inside the service's job and may end with it: ${(err as Error).message}`);
    }
  }
  const log = openSync(logPath, "a", 0o600);
  try {
    // detached = its own session, so it survives this dashboard's exit (systemd KillMode=process, launchd AbandonProcessGroup).
    // Windows: only the fallback; the supervisor's job ends this helper together with the task.
    const proc = d.spawn(argv, { detached: true, stdin: "ignore", stdout: log, stderr: log, env });
    proc.unref();
    return proc.pid;
  } finally {
    closeSync(log);
  }
}

/** The real thing; `supervised` and `exit` come from the dashboard module. */
export const realRunDeps = (supervised: boolean, exit: (code: number) => void = (c) => process.exit(c)): RunDeps => ({
  installable: updateInstallable,
  spawn: (argv, logPath) => spawnHelper(argv, logPath),
  lockHeld: updateLockHeld,
  read: readState,
  write: (s) => writeStateFile(updateStatePath(), JSON.stringify(s)),
  alive: pidAlive,
  supervised,
  exit,
  markByHand: markDashboardUpdate,
  every: (fn, ms) => { const t = setInterval(fn, ms); return () => clearInterval(t); },
  execPath: process.execPath,
});

/** The run as the page sees it: a helper that died without a final phase counts as failed. */
export function currentRun(d: Pick<RunDeps, "read" | "alive">): UpdateRunState | null {
  const s = d.read();
  if (s && !FINAL_PHASES.includes(s.phase) && !d.alive(s.pid)) return { ...s, phase: "failed", error: s.error ?? `the update helper stopped unexpectedly; see ${updateLogPath()}` };
  return s;
}

/** Where the helper asks whether the new dashboard answers: its own bound address (loopback or a wildcard bind: 127.0.0.1). */
export function probeUrlFor(bind: string | undefined, port: number): string {
  const loopbackOrAny = !bind || bind === "localhost" || bind === "0.0.0.0" || bind === "::" || bind === "::1" || bind.startsWith("127.");
  const host = loopbackOrAny ? "127.0.0.1" : bind.includes(":") && !bind.startsWith("[") ? `[${bind}]` : bind;
  return `http://${host}:${port}`;
}

/**
 * Refuses (409) when a run is active or this copy can't be updated; otherwise starts the helper and watches its state
 * file: a supervised dashboard exits with UPDATE_EXIT_CODE once the helper says `ready`; one started by hand records the
 * "Update ready" marker when the helper is done (it has nothing to restart for it).
 */
export async function startUpdateRun(probeUrl: string, d: RunDeps, opts: RunOpts = {}): Promise<UpdateRunState> {
  // Set before the first await: two simultaneous POSTs would both pass the checks below and spawn two helpers.
  if (starting) throw new CliError(alreadyRunning(), 1, "conflict");
  starting = true;
  try {
    return await start(probeUrl, d, opts);
  } finally {
    starting = false;
  }
}

let starting = false;
const alreadyRunning = () =>
  `an update is already running (state ${updateStatePath()}, lock ${updateLockPath()}); if none really is (a crashed update whose process id was reused), delete both files and try again`;

/** `back`: go to the previous version; `crashed`: nobody asked, this version kept stopping. */
export interface RunOpts { back?: boolean; crashed?: true }

async function start(probeUrl: string, d: RunDeps, { back, crashed }: RunOpts): Promise<UpdateRunState> {
  const can = await d.installable({ evenAsleep: crashed === true }); // broken as it is: sleep mode does not stop a crash run
  if (!can.ok) throw new CliError(can.why ?? "this copy cannot be updated here", 1, "conflict");
  const running = currentRun(d);
  if ((running && !FINAL_PHASES.includes(running.phase)) || (await d.lockHeld())) throw new CliError(alreadyRunning(), 1, "conflict");
  const argv = [d.execPath, "update", "--progress-file", updateStatePath(), ...(back ? ["--go-back"] : []), ...(crashed ? ["--crashed"] : []), ...(d.supervised ? ["--await-dashboard", "--probe-url", probeUrl] : [])];
  const pid = await d.spawn(argv, updateLogPath());
  // On Windows the helper runs seconds before its pid is known here: what it wrote by now (even its end) must stand.
  const written = d.read();
  const own = written?.pid === pid && running?.pid !== pid ? written : null;
  const state: UpdateRunState = own ?? { phase: "starting", step: "Starting…", done: 0, total: null, from: pkg.version, to: null, pid, supervised: d.supervised, ...(back ? { kind: "back" as const } : {}), ...(crashed ? { crashed } : {}) };
  if (!own) d.write(state);
  const stop = d.every(() => {
    const s = currentRun(d);
    if (!s || s.pid !== pid) return stop();
    if (s.phase === "ready" && d.supervised) {
      stop();
      setTimeout(() => d.exit(UPDATE_EXIT_CODE), EXIT_DELAY_MS);
    } else if (s.phase === "done-by-hand") {
      stop();
      d.markByHand(s.hostLine ?? null);
    } else if (FINAL_PHASES.includes(s.phase)) stop();
  }, POLL_MS);
  return state;
}
