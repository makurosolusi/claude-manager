import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { appDir } from "../app.paths.ts";
import { loadConfig, saveConfig } from "../config/config.store.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { liveBinPath, liveInfo } from "../install/live.binary.ts";
import { isHeadless } from "../machine/machine.headless.ts";
import { DEFAULT_DASHBOARD_PORT } from "../server/dashboard.api.ts";
import { tunnelHint } from "../server/dashboard.reach.ts";
import { refreshStaleService, serviceOp, serviceStatus, type ServiceStatus } from "../service/service.manager.ts";
import { withFileLock } from "../storage/file.lock.ts";
import type { ReadyDeps } from "./setup.ready.deps.ts";
import { CLAUDE_INSTALL_COMMAND } from "./setup.state.ts";

// `setup ready`: everything after the program is in place. Every step looks first and leaves alone what is fine,
// so running it again changes nothing. docs/plans/install-one-command-t2415.md has the table.

export interface ReadyOptions { noService?: boolean; noClaude?: boolean; noOpen?: boolean; json?: boolean }

export interface ReadyResult {
  ok: boolean;
  version: string;
  updatedFrom: string | null;
  url: string;
  service: "running" | "installed" | "none";
  claude: "found" | "installed" | "missing" | "skipped";
  notes: string[];
  errors: Record<string, string>;
}

export const CLAUDE_INSTALL_COMMAND_WINDOWS = "irm https://claude.ai/install.ps1 | iex";
/** How many ports above the taken one are tried. */
const PORT_TRIES = 20;
/** A second run waits this long for the first, which may be downloading Claude Code. */
const RUN_LOCK_MS = 10 * 60_000;

const flag = (v: string | undefined) => !!v && v !== "0";
const firstLine = (err: unknown) => (err as Error).message.split("\n")[0]!;

interface Run { deps: ReadyDeps; notes: string[]; errors: Record<string, string> }

/** Undefined for a missing or unreadable file, which therefore differs from every readable one. */
const sha256 = (path: string): Promise<string | undefined> =>
  Bun.file(path).arrayBuffer().then((b) => new Bun.CryptoHasher("sha256").update(b).digest("hex"), () => undefined);

/** Returns the version this run updated from, when it did. */
async function claudeSetup(run: Run): Promise<{ ran: boolean; deferred: boolean; from: string | null }> {
  const { deps } = run;
  const none = { ran: false, deferred: false, from: null };
  if (!deps.binary) return none;
  try {
    const before = (await liveInfo())?.version;
    // The live file itself, not what live.json recorded about it: a damaged file is installed again.
    if (before === pkg.version && (await deps.claudeSetupOk()) && (await sha256(liveBinPath())) === (await sha256(deps.binary))) return none;
    const { dashboardLine } = await deps.installSetup(deps.binary);
    if (dashboardLine) run.notes.push(dashboardLine);
    return { ran: true, deferred: !!dashboardLine, from: before && before !== pkg.version ? before : null };
  } catch (err) {
    run.errors.setup = `Claude Code setup failed: ${firstLine(err)}`;
    return none;
  }
}

async function claudeCode(run: Run, opts: ReadyOptions): Promise<ReadyResult["claude"]> {
  const { deps } = run;
  const windows = deps.platform === "win32";
  const command = windows ? CLAUDE_INSTALL_COMMAND_WINDOWS : CLAUDE_INSTALL_COMMAND;
  try {
    if (await deps.findClaude()) return "found";
    if (opts.noClaude || flag(deps.env.CLAUDE_MANAGER_NO_CLAUDE)) return "skipped";
    deps.say("Claude Code is not here yet: installing it with its own installer");
    const argv = windows ? ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command] : ["bash", "-o", "pipefail", "-c", command];
    const code = await deps.runInstaller(argv, !!opts.json);
    if (code === 0 && (await deps.findClaude())) return "installed";
    run.notes.push(`Claude Code could not be installed (exit ${code}). Install it with: ${command}`);
  } catch (err) {
    run.notes.push(`Claude Code could not be installed (${firstLine(err)}). Install it with: ${command}`);
  }
  return "missing";
}

const configuredPort = async () => (await loadConfig()).dashboardPort ?? DEFAULT_DASHBOARD_PORT;

/** Our registered dashboards on `port`, the service's own left out. */
const onPort = (deps: ReadyDeps, port: number) => deps.dashboards().filter((d) => d.port === port && deps.alive(d.pid));

/** Another program holds the port: the next free one is saved. Returns the port to use. */
async function freeUpPort(run: Run, status: ServiceStatus | null): Promise<{ port: number; moved: boolean }> {
  const { deps } = run;
  const port = await configuredPort();
  const same = { port, moved: false };
  if (onPort(deps, port).length || (status?.running && (await deps.probe(port)) !== null) || (await deps.portFree(port))) return same;
  for (let p = port + 1; p <= port + PORT_TRIES; p++) {
    if (!(await deps.portFree(p))) continue;
    await withConfigLock(async () => saveConfig({ ...(await loadConfig()), dashboardPort: p }));
    run.notes.push(`Port ${port} is used by another program; the dashboard now uses port ${p}`);
    return { port: p, moved: true };
  }
  run.notes.push(`Port ${port} is used by another program, and the next ${PORT_TRIES} ports are taken too`);
  return same;
}

/**
 * A dashboard started by hand makes way when it has no terminals open. When no service takes over (`toService` false) it
 * only has to when it serves another version.
 */
async function takeOver(run: Run, port: number, status: ServiceStatus | null, toService: boolean): Promise<"none" | "stopped" | "left"> {
  const { deps } = run;
  // Windows reports no pid for a running task, so its dashboard cannot be told from one started by hand.
  if (status?.running && status.pid === undefined) return "none";
  const hand = onPort(deps, port).filter((d) => d.pid !== status?.pid);
  if (!hand.length) return "none";
  if (!toService && (!deps.binary || hand.every((d) => d.version === pkg.version))) return "none";
  const shells = await deps.openShells();
  if (shells !== 0) {
    const why = shells === null ? "it cannot say whether terminals are open in it" : `${shells} terminal${shells === 1 ? " is" : "s are"} open in it`;
    run.notes.push(`Left the dashboard started by hand running: ${why}`);
    return "left";
  }
  for (const d of hand) deps.stop(d.pid);
  for (const until = Date.now() + deps.stopWaitMs; hand.some((d) => deps.alive(d.pid)); await Bun.sleep(deps.pollMs)) {
    if (Date.now() < until) continue;
    run.notes.push("Left the dashboard started by hand running: it did not stop when asked");
    return "left";
  }
  return "stopped";
}

/** Installs, starts or rewrites the service; false when it could not. `restart`: a running one must pick up a change. */
async function useService(run: Run, port: number, status: ServiceStatus, restart: boolean): Promise<{ ok: boolean; changed: boolean; reason?: string }> {
  const { service } = run.deps;
  try {
    if (!status.installed) await serviceOp("install", port, service);
    else {
      const refreshed = await refreshStaleService(service);
      if (!status.running) await serviceOp("start", port, service);
      else if (restart) await serviceOp("restart", port, service);
      else return { ok: true, changed: refreshed };
    }
    return { ok: true, changed: true };
  } catch (err) {
    const reason = firstLine(err);
    run.notes.push(`The background service did not start: ${reason}`);
    return { ok: false, changed: false, reason };
  }
}

/** Waits for the dashboard to answer, with this version when this run started or replaced it. */
async function waitForDashboard(deps: ReadyDeps, port: number, version: string | null): Promise<boolean> {
  for (const until = Date.now() + deps.waitMs; ; await Bun.sleep(deps.pollMs)) {
    const answered = await deps.probe(port);
    if (answered !== null && (version === null || answered === version)) return true;
    if (Date.now() >= until) return false;
  }
}

async function ready(opts: ReadyOptions, deps: ReadyDeps): Promise<{ result: ReadyResult; lines: string[] }> {
  const run: Run = { deps, notes: [], errors: {} };
  const before = deps.dashboards().find((d) => deps.alive(d.pid));
  const wasAnswering = (await deps.probe(before?.port ?? (await configuredPort()))) !== null;

  const setup = await claudeSetup(run);
  const claude = await claudeCode(run, opts);

  const noService = opts.noService || flag(deps.env.CLAUDE_MANAGER_NO_SERVICE);
  const sudo = !!deps.env.SUDO_USER;
  let reason = sudo ? "run it again without sudo" : noService ? "the service was turned off for this run" : undefined;
  let status = sudo ? null : await serviceStatus(deps.service);
  if (status && !status.supported) {
    reason ??= status.platform === "linux" ? "there is no systemd here" : `service mode is not supported on ${status.platform}`;
    status = null;
  }
  const wanted = noService ? null : status;

  let port = await configuredPort();
  let changed = false;
  let left = false;
  let served = false;
  let failed = false;
  try {
    const moved = await freeUpPort(run, status);
    port = moved.port;
    const taken = sudo ? "none" : await takeOver(run, port, status, !!wanted);
    left = taken === "left";
    changed = taken === "stopped" || moved.moved;
    if (left) reason ??= "the dashboard was started by hand and was left running";
    else if (wanted) {
      const s = await useService(run, port, wanted, changed);
      served = s.ok;
      failed = !s.ok;
      changed ||= s.changed;
      reason ??= s.reason;
    }
    if (!left && !served && (await deps.probe(port)) === null) {
      changed = true;
      await deps.startAlone();
    }
  } catch (err) {
    run.notes.push(`Starting the dashboard failed: ${firstLine(err)}`);
  }

  const url = `http://127.0.0.1:${port}`;
  const expect = deps.binary && !run.errors.setup && !left && !setup.deferred && (setup.ran || changed) ? pkg.version : null;
  const answers = await waitForDashboard(deps, port, expect);
  if (!answers) {
    const log = deps.lastLogLine();
    run.errors.dashboard = `the dashboard does not answer at ${url}${expect ? ` with version ${expect}` : ""}${log ? `; last log line: ${log}` : "; its log is empty"}`;
  }

  // Asked again: this run may have installed it.
  const after = status ? await serviceStatus(deps.service) : null;
  const starts = !!after?.installed && !failed;
  const headless = isHeadless(deps.platform, deps.env);
  const remote = headless || !!deps.env.SSH_CONNECTION;
  if (answers && !opts.noOpen && deps.isTTY && !deps.env.CI && !remote && !wasAnswering) deps.browse(url);

  const ok = !Object.keys(run.errors).length;
  const result: ReadyResult = {
    ok, version: pkg.version, updatedFrom: setup.from, url, claude, notes: run.notes, errors: run.errors,
    service: after?.installed ? (after.running ? "running" : "installed") : "none",
  };
  const lines = [
    ...run.notes,
    ...Object.values(run.errors),
    ok ? `claude-manager ${pkg.version} is ready${setup.from ? ` (updated from ${setup.from})` : ""}.` : `claude-manager ${pkg.version} is not ready.`,
    `Dashboard: ${url}${remote ? ` (from your laptop: ${tunnelHint(port, deps.env)[1]!.trim()})` : ""}`,
    starts ? "It starts by itself when you log in." : `It does not start by itself after a restart: ${reason ?? "no service is installed"}.`,
  ];
  return { result, lines };
}

/** Sleep mode refuses before anything changes; the lock makes a second run wait for the first. */
export async function setupReady(opts: ReadyOptions, deps: ReadyDeps): Promise<{ result: ReadyResult; lines: string[] }> {
  await deps.assertAwake();
  return withFileLock(join(appDir(), "setup-ready.lock"), () => ready(opts, deps), { timeoutMs: RUN_LOCK_MS, staleMs: RUN_LOCK_MS });
}
