import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { darwinPlatform, linuxPlatform, type Plan, type Runner, type ServicePlatform, type Step } from "./service.platform.ts";
import { isHeadless, systemdBooted, inContainer } from "../machine/machine.headless.ts";
import { windowsPowerShellEnv } from "../machine/powershell.env.ts";
import { lingerText, noSystemdMessage, tryEnableLinger } from "./service.linux.ts";
import { win32Platform, windowsUserId } from "./service.win32.ts";
import { isSupervised, plistPath, refreshedUnit,SERVICE_LOG_MAX_BYTES, serviceLogPath, unitWithClaudeDirs, withProcessType, withStopLimit } from "./service.units.ts";
import { markLastOnPurpose } from "../update/update.crash.ts";
import { appDir } from "../app.paths.ts";

export { SERVICE_LOG_MAX_BYTES };

// Service mode: install, inspect and control the OS-supervised dashboard. Every side effect goes through ServiceDeps.

/** GET /api/service and every service write answer this shape. */
export interface ServiceStatus {
  supported: boolean;
  platform: string;
  installed: boolean;
  running: boolean;
  pid?: number;
  logPath: string;
  unitPath?: string;
  tccBlocked?: boolean;
  tccPending?: boolean;
  message?: string;
}

export interface ServiceDeps {
  platform: NodeJS.Platform;
  uid: number;
  user: string;
  run: Runner;
  /** Runs steps in a detached shell after a short delay, so they may stop this process after it has answered. */
  detach: (steps: Step[]) => void;
  /** True when something already answers on the dashboard port. */
  portBusy: (port: number) => Promise<boolean>;
  lingerEnabled: (user: string) => boolean;
  /** Linux only: systemd is the running init. Left out means yes. */
  systemd?: boolean;
  /** Linux with no display (a server). Left out means no. */
  headless?: boolean;
  /** This process is the dashboard the supervisor runs. */
  supervised: boolean;
  /** Ends this process shortly (so the HTTP answer flushes); only a supervised dashboard calls it. */
  exitSoon: (code: number) => void;
}

export type ServiceOp = "install" | "uninstall" | "start" | "stop" | "restart";

const PORT_PROBE_MS = 1000;
/** Lets the HTTP answer flush before a detached step stops this process. */
const DETACH_DELAY_S = 1;
const quote = (a: string) => `'${a.replace(/'/g, "'\\''")}'`;

export const unsupportedMessage = (platform: string, systemd = true) =>
  platform === "linux" && !systemd ? noSystemdMessage(inContainer(process.env, existsSync)) : `Service mode is not supported on ${platform} yet. Run "claude-manager dashboard" in a terminal instead.`;
export const tccMessage = () =>
  `macOS blocked access to ~/Documents: grant Full Disk Access to ${liveBinPath()} (System Settings > Privacy & Security), or move repos.`;
export const lingerMessage = (user: string, headless = false) => lingerText(user, headless);

async function spawnRun(argv: string[]) {
  const p = Bun.spawn(argv, { env: windowsPowerShellEnv(), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
}

/**
 * `dashboard`: the caller is the dashboard process (the API module). On Windows the supervised marker is only trusted
 * there, because every child of the dashboard inherits it, a `claude-manager service stop` run from a chat included.
 */
export function defaultDeps(dashboard = false): ServiceDeps {
  return {
    platform: process.platform,
    uid: process.getuid?.() ?? 0,
    user: process.env.USER || userInfo().username,
    run: spawnRun,
    detach: (steps) => {
      const script = `sleep ${DETACH_DELAY_S}; ${steps.map((s) => `${s.argv.map(quote).join(" ")} >> ${quote(serviceLogPath())} 2>&1`).join("; ")}`;
      Bun.spawn(["/bin/sh", "-c", script], { detached: true, stdio: ["ignore", "ignore", "ignore"] }).unref();
    },
    // A refused or timed-out connection means the port is free; that is the answer, not an error.
    portBusy: (port) => fetch(`http://127.0.0.1:${port}/api/session`, { signal: AbortSignal.timeout(PORT_PROBE_MS) }).then(() => true, () => false),
    lingerEnabled: (user) => existsSync(join("/var/lib/systemd/linger", user)),
    systemd: systemdBooted(existsSync),
    headless: isHeadless(process.platform, process.env),
    supervised: isSupervised() && (dashboard || process.platform !== "win32"),
    exitSoon: (code) => void setTimeout(() => process.exit(code), DETACH_DELAY_S * 1000),
  };
}

const platformOf = (d: ServiceDeps): ServicePlatform | null =>
  d.platform === "darwin" ? darwinPlatform(d.uid) : d.platform === "linux" && d.systemd !== false ? linuxPlatform() : d.platform === "win32" ? win32Platform(windowsUserId(d.user), d.supervised) : null;

/**
 * Keeps one older log: copies daemon.log over `daemon.log.1`, then truncates it. Copy-then-truncate, not rename, because
 * the supervisor already opened daemon.log (append mode) as this process's stdout. Returns true when it rotated; a
 * failure is logged and the dashboard starts anyway. ponytail: lines written between copy and truncate are lost.
 */
export function rotateServiceLog(path = serviceLogPath(), max = SERVICE_LOG_MAX_BYTES, platform = process.platform): boolean {
  if (platform === "win32") return false; // the task's script rotates it before each start: cmd holds this file open here
  try {
    if (!existsSync(path) || statSync(path).size <= max) return false;
    copyFileSync(path, `${path}.1`);
    truncateSync(path, 0);
    return true;
  } catch (err) {
    console.error(`service: could not rotate ${path}: ${(err as Error).message}`);
    return false;
  }
}

export type TccState = "ok" | "blocked" | "pending";

export const tccPendingMessage = () =>
  "macOS is asking for access to your Documents folder; click Allow or grant access in System Settings > Privacy & Security.";
/** Printed after a self-update on macOS: the new ad-hoc-signed binary loses its earlier privacy grants. */
export const tccUpdateNote = (platform: string = process.platform) =>
  platform === "darwin" ? `note: ${tccPendingMessage().replace("is asking for", "may ask again for")}` : null;

/**
 * Stub for `serviceStatus`: no service-side Documents probe is recorded any more (it listed a protected folder from the
 * dashboard process). The host measures each area; `claude-manager doctor` reports them (src/commands/doctor.privacy.ts).
 */
export function readTcc(): TccState | null {
  return null;
}

export async function serviceStatus(d = defaultDeps()): Promise<ServiceStatus> {
  const logPath = serviceLogPath();
  const p = platformOf(d);
  if (!p) return { supported: false, platform: d.platform, installed: false, running: false, logPath, message: unsupportedMessage(d.platform, d.systemd !== false) };
  const installed = existsSync(p.unitPath());
  // Windows: the state query starts PowerShell (seconds on a cold or ARM machine), so skip it when no task was written.
  const { running, pid } = p.name === "win32" && !installed ? { running: false, pid: undefined } : p.parseStatus(await d.run(p.statusStep().argv));
  const out: ServiceStatus = { supported: true, platform: d.platform, installed, running, ...(pid ? { pid } : {}), logPath, unitPath: p.unitPath() };
  const tcc = p.name === "darwin" && installed ? readTcc() : null;
  if (tcc === "blocked") return { ...out, tccBlocked: true, message: tccMessage() };
  if (tcc === "pending") return { ...out, tccPending: true, message: tccPendingMessage() };
  if (p.name === "linux" && installed && !d.lingerEnabled(d.user)) return { ...out, message: lingerMessage(d.user, d.headless) };
  return out;
}

async function runStep(d: ServiceDeps, s: Step) {
  const r = await d.run(s.argv);
  if (r.code !== 0 && !s.mayFail) {
    if (s.failure) throw new CliError(s.withOutput ? `${s.failure}\n${r.stderr.trim()}` : s.failure, 1, "server");
    throw new CliError(`"${s.argv.join(" ")}" failed (exit ${r.code}): ${(r.stderr || r.stdout).trim() || "no output"}${s.hint ? `\n${s.hint}` : ""}`, 1, "server");
  }
}

/** Holds the time of the last asked-for stop or uninstall; gone once the service is started again, by the next login too. */
const stoppedPath = () => join(appDir(), "run", "service-stopped");

/** Never throws: a stop or start must not fail over its marker. */
function markStopped(stopped: boolean): void {
  try {
    if (!stopped) return rmSync(stoppedPath(), { force: true });
    mkdirSync(dirname(stoppedPath()), { recursive: true, mode: 0o700 });
    writeFileSync(stoppedPath(), String(Date.now()), { mode: 0o600 });
  } catch (err) {
    console.error(`service: could not ${stopped ? "write" : "remove"} ${stoppedPath()}: ${(err as Error).message}`);
  }
}

/** A supervised dashboard that starts calls this: it runs, so an earlier stop is over. */
export const forgetStop = (): void => markStopped(false);

/**
 * The one rule for every program change: the owner stopped (or uninstalled) the service and it still does not run, so it
 * is left that way. A marker beside a running service means nothing; the dashboard removes it as it starts (`forgetStop`).
 */
export async function isStoppedOnPurpose(d = defaultDeps()): Promise<boolean> {
  return existsSync(stoppedPath()) && !(await serviceStatus(d)).running;
}

function writeUnit(file: NonNullable<Plan["write"]>): void {
  mkdirSync(dirname(file.path), { recursive: true });
  mkdirSync(dirname(serviceLogPath()), { recursive: true, mode: 0o700 });
  writeFileSync(file.path, file.content, { mode: 0o600, encoding: file.encoding });
}

/**
 * Files and `pre` steps now; `post` now, or detached when this process is the supervised dashboard. `endsRun`: `post`
 * ends the running dashboard, so its start is marked as ended on purpose (update.crash.ts), not as a crash.
 */
async function runPlan(d: ServiceDeps, plan: Plan, endsRun = true): Promise<"now" | "detached"> {
  if (plan.write) writeUnit(plan.write);
  for (const s of plan.pre) await runStep(d, s);
  if (plan.remove) rmSync(plan.remove, { force: true });
  if (endsRun) markLastOnPurpose();
  if (d.supervised && plan.exit === undefined) {
    d.detach(plan.post);
    return "detached";
  }
  for (const s of plan.post) await runStep(d, s);
  if (d.supervised && plan.exit !== undefined) {
    d.exitSoon(plan.exit);
    return "detached";
  }
  return "now";
}

/**
 * For an installed plist without a process type: launchd reads the file only when it loads the job, so it is written here
 * and the plan returned loads it afresh. The key in the file thereby always means it is in effect. Null when there is
 * nothing to add, and when the file can't be read or written: the caller then goes on as without it.
 */
function freshPlan(p: ServicePlatform): Plan | null {
  if (p.name !== "darwin") return null;
  try {
    const text = readFileSync(p.unitPath(), "utf8");
    const content = withProcessType(text);
    if (content === text) return null;
    writeUnit({ path: p.unitPath(), content });
    return { pre: [], post: p.install().post };
  } catch (err) {
    console.error(`service: could not add the process type to ${p.unitPath()}, leaving it as it is: ${(err as Error).message}`);
    return null;
  }
}

const restartPlan = (p: ServicePlatform): Plan => freshPlan(p) ?? p.restart();

/**
 * Every road to a new version ends in a start of the dashboard (an update from inside the app only exits with 75), so
 * this is where an old plist is found. True when the job is about to be loaded afresh, which ends this process. Only the
 * job's own process does it: a program started from a chat inherits the supervised marker. Never throws.
 */
export async function loadAfreshOnce(d = defaultDeps(true), pid = process.pid): Promise<boolean> {
  try {
    const p = d.supervised && d.platform === "darwin" ? platformOf(d) : null;
    if (!p || !existsSync(p.unitPath())) return false;
    const text = readFileSync(p.unitPath(), "utf8");
    // Compared before launchd is asked: a start with the key costs no extra process.
    if (withProcessType(text) === text || (await serviceStatus(d)).pid !== pid) return false;
    const plan = freshPlan(p);
    if (!plan) return false;
    await runPlan(d, plan);
    return true;
  } catch (err) {
    console.error(`service: could not load ${plistPath()} afresh at the start: ${(err as Error).message}`);
    return false;
  }
}

const RUNNING_AFTER: Record<ServiceOp, boolean> = { install: true, start: true, restart: true, uninstall: false, stop: false };

/** Runs one service operation; `port` is the dashboard port `install` checks for a dashboard started by hand. */
export async function serviceOp(op: ServiceOp, port: number, d = defaultDeps()): Promise<ServiceStatus> {
  const p = platformOf(d);
  if (!p) throw new CliError(unsupportedMessage(d.platform, d.systemd !== false));
  const before = await serviceStatus(d);
  if (op === "uninstall" && !before.installed) return before;
  if (op === "install") {
    if (!existsSync(liveBinPath())) throw new CliError(`the live binary ${liveBinPath()} is missing: run "claude-manager install" from the compiled binary first`, 1, "conflict");
    if (!before.running && (await d.portBusy(port))) {
      throw new CliError(`a dashboard started by hand is already on port ${port}. Stop it first (Ctrl+C in its terminal), then install the service again.`, 1, "conflict");
    }
  } else if (!before.installed) {
    throw new CliError(`the service is not installed: run "claude-manager service install"`, 1, "not_found");
  }
  if (op === "install" && p.name === "linux") await tryEnableLinger(d);
  markStopped(!RUNNING_AFTER[op]); // before the steps: a stop from the dashboard ends this process
  const when = await runPlan(d, op === "restart" ? restartPlan(p) : p[op](), op !== "start");
  if (when === "now") return serviceStatus(d);
  // The detached steps have not run yet: report the state they lead to (the old pid is going away).
  const after = await serviceStatus(d);
  delete after.pid;
  return { ...after, running: RUNNING_AFTER[op] };
}

/** install / update: an installed service restarts on the new live binary instead of serving a stale dashboard. */
export async function restartServiceIfInstalled(d = defaultDeps()): Promise<boolean> {
  const p = platformOf(d);
  if (!p || !existsSync(p.unitPath()) || (await isStoppedOnPurpose(d))) return false;
  markStopped(false);
  await runPlan(d, restartPlan(p));
  return true;
}

/** The unit this process can bring up to date: an installed plist or systemd unit (the Windows task is never stale). */
const patchable = (d: ServiceDeps): ServicePlatform | null => {
  const p = platformOf(d);
  return p && p.name !== "win32" && existsSync(p.unitPath()) ? p : null;
};

/** Writes the missing stop limit and restarts nothing; false when the unit has one. */
async function writeStopLimit(d: ServiceDeps, p: ServicePlatform, text: string): Promise<boolean> {
  const content = withStopLimit(text);
  if (content === text) return false;
  writeUnit({ path: p.unitPath(), content });
  if (p.reload) await runStep(d, p.reload);
  return true;
}

/** Before an install or update restarts the service: the stop limit, when the unit lacks it. A failure is logged, never fatal. */
export async function addStopLimit(d = defaultDeps()): Promise<void> {
  try {
    const p = patchable(d);
    if (p) await writeStopLimit(d, p, readFileSync(p.unitPath(), "utf8"));
  } catch (err) {
    console.error(`service: adding the stop limit to the unit failed: ${(err as Error).message}`);
  }
}

/** What `refreshStaleService` did: "folders" rewrote and reloaded the unit, "limit" wrote it and restarted nothing. */
export type Refreshed = "folders" | "limit" | false;

/**
 * `setup repair` (the app runs it at each launch): an installed unit written without Claude Code's install folders on
 * PATH (a Claude installed after it stays unseen) is written again and reloaded; one that only lacks the stop limit is
 * written without restarting anything. False when nothing was stale.
 */
export async function refreshStaleService(d = defaultDeps()): Promise<Refreshed> {
  const p = patchable(d);
  if (!p) return false;
  const text = readFileSync(p.unitPath(), "utf8");
  if (unitWithClaudeDirs(text) === null) return (await writeStopLimit(d, p, text)) ? "limit" : false;
  const write = { path: p.unitPath(), content: refreshedUnit(text)! };
  if (await isStoppedOnPurpose(d)) {
    writeUnit(write); // the install plan would start it
    if (p.reload) await runStep(d, p.reload);
    return "limit"; // written, nothing restarted
  }
  await runPlan(d, { ...p.install(), write }); // the install plan's reload, with the patched file
  return "folders";
}

/** claude-manager uninstall: removes the service; false when none was installed. */
export async function removeServiceIfInstalled(d = defaultDeps()): Promise<boolean> {
  const p = platformOf(d);
  if (!p || !existsSync(p.unitPath())) return false;
  markStopped(true);
  await runPlan(d, p.uninstall());
  return true;
}
