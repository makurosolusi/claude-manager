import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { darwinPlatform, linuxPlatform, type Plan, type Runner, type ServicePlatform, type Step } from "./service.platform.ts";
import { isHeadless, systemdBooted, inContainer } from "../machine/machine.headless.ts";
import { lingerText, noSystemdMessage, tryEnableLinger } from "./service.linux.ts";
import { win32Platform, windowsUserId } from "./service.win32.ts";
import { isSupervised, SERVICE_LOG_MAX_BYTES, serviceLogPath, unitWithClaudeDirs } from "./service.units.ts";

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
const tccPath = () => join(appDir(), "run", "service.tcc.json");
const quote = (a: string) => `'${a.replace(/'/g, "'\\''")}'`;

export const unsupportedMessage = (platform: string, systemd = true) =>
  platform === "linux" && !systemd ? noSystemdMessage(inContainer(process.env, existsSync)) : `Service mode is not supported on ${platform} yet. Run "claude-manager dashboard" in a terminal instead.`;
export const tccMessage = () =>
  `macOS blocked access to ~/Documents: grant Full Disk Access to ${liveBinPath()} (System Settings > Privacy & Security), or move repos.`;
export const lingerMessage = (user: string, headless = false) => lingerText(user, headless);

async function spawnRun(argv: string[]) {
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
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

/** The supervised dashboard on macOS records whether TCC lets it list ~/Documents; status reads it back. */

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

/** How long a Documents probe may stay unanswered before it is recorded as "pending" (a macOS prompt nobody clicked). */
export const TCC_PROBE_TIMEOUT_MS = 5000;
export type TccState = "ok" | "blocked" | "pending";

export const tccPendingMessage = () =>
  "macOS is asking for access to your Documents folder; click Allow or grant access in System Settings > Privacy & Security.";
/** Printed after a self-update on macOS: the new ad-hoc-signed binary loses its earlier privacy grants. */
export const tccUpdateNote = (platform: string = process.platform) =>
  platform === "darwin" ? `note: ${tccPendingMessage().replace("is asking for", "may ask again for")}` : null;

function writeTcc(state: TccState, dir: string): void {
  try {
    mkdirSync(dirname(tccPath()), { recursive: true, mode: 0o700 });
    writeFileSync(tccPath(), `${JSON.stringify({ state, blocked: state === "blocked", dir, at: new Date().toISOString() })}\n`);
  } catch (err) {
    console.error(`service: could not write ${tccPath()}: ${(err as Error).message}`);
  }
}

/**
 * Lists `dir` off the main thread and records ok / blocked / pending in service.tcc.json. Never rejects and never
 * blocks the caller past `timeoutMs`: a prompt nobody answered is recorded as "pending", and the file is rewritten if
 * the probe settles later. Only an explicit owner request may probe a protected folder: nothing calls this at startup
 * (docs/signing.md, layer A), as listing one can raise a privacy prompt.
 */
export async function recordTccProbe(
  opts: { dir: string; timeoutMs?: number; probe?: (dir: string) => Promise<unknown> },
): Promise<TccState> {
  const { dir, timeoutMs = TCC_PROBE_TIMEOUT_MS, probe = readdir } = opts;
  const settled = probe(dir).then(
    (): TccState => "ok",
    (err): TccState => {
      const code = (err as NodeJS.ErrnoException).code;
      return code === "EPERM" || code === "EACCES" ? "blocked" : "ok";
    },
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<TccState>((resolve) => (timer = setTimeout(() => resolve("pending"), timeoutMs)));
  const first = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  const record = (state: TccState) => {
    writeTcc(state, dir);
    if (state === "blocked") console.error(`service: ${tccMessage()}`);
    if (state === "pending") console.error(`service: ${tccPendingMessage()}`);
  };
  record(first);
  if (first === "pending") void settled.then((state) => writeTcc(state, dir));
  return first;
}

/** The last recorded probe state; null when none was recorded. */
export function readTcc(): TccState | null {
  if (!existsSync(tccPath())) return null;
  try {
    const f = JSON.parse(readFileSync(tccPath(), "utf8")) as { state?: TccState; blocked?: boolean };
    return f.state ?? (f.blocked ? "blocked" : "ok");
  } catch (err) {
    throw new Error(`read ${tccPath()}: ${(err as Error).message}`, { cause: err });
  }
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
    throw new CliError(`"${s.argv.join(" ")}" failed (exit ${r.code}): ${(r.stderr || r.stdout).trim() || "no output"}${s.hint ? `\n${s.hint}` : ""}`, 1, "server");
  }
}

/** Files and `pre` steps now; `post` now, or detached when this process is the supervised dashboard. */
async function runPlan(d: ServiceDeps, plan: Plan): Promise<"now" | "detached"> {
  if (plan.write) {
    mkdirSync(dirname(plan.write.path), { recursive: true });
    mkdirSync(dirname(serviceLogPath()), { recursive: true, mode: 0o700 });
    writeFileSync(plan.write.path, plan.write.content, { mode: 0o600, encoding: plan.write.encoding });
  }
  for (const s of plan.pre) await runStep(d, s);
  if (plan.remove) rmSync(plan.remove, { force: true });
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
  const when = await runPlan(d, p[op]());
  if (when === "now") return serviceStatus(d);
  // The detached steps have not run yet: report the state they lead to (the old pid is going away).
  const after = await serviceStatus(d);
  delete after.pid;
  return { ...after, running: RUNNING_AFTER[op] };
}

/** install / update: an installed service restarts on the new live binary instead of serving a stale dashboard. */
export async function restartServiceIfInstalled(d = defaultDeps()): Promise<boolean> {
  const p = platformOf(d);
  if (!p || !existsSync(p.unitPath())) return false;
  await runPlan(d, p.restart());
  return true;
}

/**
 * `setup repair` (the app runs it at each launch): an installed unit written without Claude Code's install folders on
 * PATH is written again and reloaded, so the service finds a Claude installed after it. False when nothing was stale.
 */
export async function refreshStaleService(d = defaultDeps()): Promise<boolean> {
  const p = platformOf(d);
  // The Windows task carries no PATH of its own (it inherits the user's), so it is never stale.
  if (!p || p.name === "win32" || !existsSync(p.unitPath())) return false;
  const content = unitWithClaudeDirs(readFileSync(p.unitPath(), "utf8"));
  if (content === null) return false;
  await runPlan(d, { ...p.install(), write: { path: p.unitPath(), content } }); // the install plan's reload, with the patched file
  return true;
}

/** claude-manager uninstall: removes the service; false when none was installed. */
export async function removeServiceIfInstalled(d = defaultDeps()): Promise<boolean> {
  const p = platformOf(d);
  if (!p || !existsSync(p.unitPath())) return false;
  await runPlan(d, p.uninstall());
  return true;
}
