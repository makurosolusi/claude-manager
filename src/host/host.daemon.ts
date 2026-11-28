import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { MANAGERS_DEFAULTS, managersSettings, type ManagersSettings } from "../config/config.managers.ts";
import { loadConfig, loadConfigSync } from "../config/config.store.ts";
import { loadManifest, type InstallRecord } from "../install/install.manifest.ts";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { Approvals } from "./approvals.ts";
import type { UiEvent } from "./chat.events.ts";
import { rebuildFromOwned } from "./crash.recovery.ts";
import { CrashResumer, markHostRestarts } from "./crash.resume.ts";
import { health, orphansWarning, stateCorruptWarning, type Warning } from "./health.ts";
import { healthContext, readClaudeVersion, readPolicyInstalled, type HostFacts } from "./health.context.ts";
import { HostBrain, type HostBrainDeps } from "./host.brain.ts";
import { pingHost } from "./host.client.ts";
import { buildHandlers, guardHandlers, Subscribers } from "./host.dispatch.ts";
import { ensureHostDir, hostPidPath, hostServeLockPath, hostSockPath } from "./host.paths.ts";
import { policyHandlers, type PolicyDeps } from "./host.policy.ts";
import { serveHost, type HostHandler, type HostHandlers } from "./host.socket.ts";
import { emptyState, flushState, hostLog, loadState, loadStateOrRecover, removePidIf, writePid } from "./host.state.ts";
import type { HostEvent, ManagerRecord, PingResult } from "./host.types.ts";
import { runAgents, type ContinueDeps } from "./manager.continue.ts";
import { ManagerRegistry, type RegistryDeps } from "./manager.registry.ts";
import { DEFAULT_CLAUDE_BIN } from "./manager.spawn.ts";
import { runNotify, type NotifyKind } from "./notify.ts";
import { copyIncremental, restore as vaultRestore } from "./vault.ts";

/** How long a starting daemon probes an existing socket before treating it as dead. */
const PROBE_TIMEOUT_MS = 1000;
/** Idle-reap check and vault copy of running managers (PLAN/10 §5.4, §7.2). */
export const REAP_INTERVAL_MS = 60_000;
export const VAULT_COPY_INTERVAL_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface DaemonOptions {
  /** Verb handlers. `ping` and `shutdown` are the daemon's own. */
  handlers?: HostHandlers;
  /** Runs on graceful stop before the socket closes: stop children, mark them `suspended` (PLAN/10 §4.1). */
  onShutdown?: () => void | Promise<void>;
  /** Live managers for `ping` and the default `list`; defaults to the state loaded at boot. */
  managers?: () => ManagerRecord[];
  /** Host-level warnings for `ping`. */
  health?: () => Warning[];
}

/** hostLog that falls back to stderr, for the shutdown path (which must finish even when the log can't be written). */
function logAlways(line: string): void {
  try {
    hostLog(line);
  } catch (err) {
    console.error(`${line} (host.log unwritable: ${msg(err)})`);
  }
}

export interface DaemonHandle {
  pid: number;
  startedAt: string;
  /** Resolves once the daemon has fully stopped. */
  closed: Promise<void>;
  /** Graceful stop (idempotent). */
  shutdown(why: string): Promise<void>;
}

/**
 * Runs the host in this process: refuses when a live host answers on the socket, else removes stale socket/pid files,
 * binds the socket, writes host.pid. Check-and-bind happens under `serve.lock`, so two daemons can't both bind.
 * A function `input` runs once the probe passed (so it may take over owned.json and state.json).
 */
export async function runDaemon(input: DaemonOptions | (() => DaemonOptions) = {}): Promise<DaemonHandle> {
  ensureHostDir();
  const startedAt = new Date();
  let boot = emptyState();
  try {
    boot = loadState(); // read only: a running host may own it; the manager host moves a corrupt file aside after the probe
  } catch (err) {
    hostLog(`state file unreadable at start: ${msg(err)}`);
  }
  let opts: DaemonOptions = typeof input === "function" ? {} : input;
  const managers = () => (opts.managers ?? (() => boot.managers))();
  const ping = (): PingResult => ({
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    uptimeMs: Date.now() - startedAt.getTime(),
    managers: managers().length,
    version: pkg.version,
    health: opts.health?.() ?? [],
  });

  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  let stopping: Promise<void> | null = null;
  let server: ReturnType<typeof serveHost> | undefined;

  /** One shutdown step: a failure is logged and the next step still runs. */
  const step = async (what: string, fn: () => unknown) => {
    try {
      await fn();
    } catch (err) {
      logAlways(`shutdown: ${what} failed: ${msg(err)}`);
    }
  };
  // The listener goes first, so no new request lands while the children stop; closed always resolves.
  const shutdown = (why: string) =>
    (stopping ??= (async () => {
      try {
        logAlways(`stopping: ${why}`);
        await step("closing the socket", () => server?.stop());
        await step("stopping managers", () => opts.onShutdown?.());
        await step("saving state", flushState);
        await step("removing host.pid", () => removePidIf(process.pid));
        logAlways("stopped");
      } finally {
        resolveClosed();
      }
    })());

  await withFileLock(hostServeLockPath(), async () => {
    const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
    if (live) throw new CliError(`claude-manager host is already running (pid ${live.pid})`, 1, "conflict");
    rmSync(hostPidPath(), { force: true });
    if (typeof input === "function") opts = input();
    const handlers: HostHandlers = {
      ...guardHandlers({ list: () => ({ managers: managers() }), ...opts.handlers }, () => stopping !== null),
      ping,
      shutdown: () => {
        // Reply first; the stop runs after the reply is written.
        setTimeout(() => shutdown("stop requested").catch((err: unknown) => hostLog(`shutdown failed: ${msg(err)}`)), 0);
        return { stopping: true };
      },
    };
    server = serveHost({ handlers, path: hostSockPath(), log: hostLog });
    writePid(process.pid);
  });
  hostLog(`started pid ${process.pid} (v${pkg.version})`);
  return { pid: process.pid, startedAt: startedAt.toISOString(), closed, shutdown };
}

export interface ManagerHostOptions {
  /** Defaults to config.json's managers settings. */
  settings?: ManagersSettings;
  /** test-only: registry overrides (claudeBin, env, timeouts, spawn). */
  registry?: Partial<RegistryDeps>;
  /** test-only: replaces the `claude --version` read at start. */
  claudeVersion?: () => Promise<string | null>;
  /** test-only: policy-request overrides (apply, loadConfig, audit). */
  policy?: Partial<PolicyDeps>;
  /** test-only: replaces `claude agents --json` for `continue`. */
  agents?: ContinueDeps["agents"];
  /** test-only: brain overrides (summarize, installs, queue file, clock). */
  brain?: Partial<HostBrainDeps>;
}

function loadSettings(): ManagersSettings {
  try {
    const { settings, warnings } = managersSettings(loadConfigSync());
    for (const w of warnings) hostLog(`config: ${w}`);
    return settings;
  } catch (err) {
    hostLog(`config unreadable, using the managers defaults: ${msg(err)}`);
    return { ...MANAGERS_DEFAULTS };
  }
}

/** A broken policy file must not hang approvals: log it and ask the owner. */
function loadSnapshot(): PolicySnapshot | null {
  try {
    return existsSync(policySnapshotPath()) ? parseSnapshot(readFileSync(policySnapshotPath(), "utf8")) : null;
  } catch (err) {
    hostLog(`policy snapshot unreadable, asking the owner: ${msg(err)}`);
    return null;
  }
}

/**
 * `host serve`: the daemon with the manager registry, subscriber fan-out, notifications, crash recovery, vault copies,
 * idle reaping and policy requests (PLAN/10 §4, §5.4, §7.2, §7.3, §8, §10.4).
 */
export function startManagerHost(o: ManagerHostOptions = {}): Promise<DaemonHandle> {
  return runDaemon(() => {
    const settings = o.settings ?? loadSettings();
    const log = hostLog;
    const approvals = new Approvals({ timeoutMin: settings.approvalTimeoutMin });
    approvals.onAuditError = log;
    const subscribers = new Subscribers();
    let registry: ManagerRegistry | undefined;
    const claudeBin = o.registry?.claudeBin ?? [process.env.CLAUDE_MANAGER_CLAUDE_BIN || DEFAULT_CLAUDE_BIN];
    let installs: InstallRecord[] = [];
    const refreshInstalls = () => loadManifest().then((m) => void (installs = Object.values(m.installs))).catch((err: unknown) => log(`install manifest unknown: ${msg(err)}`));
    void refreshInstalls();
    const brain = new HostBrain({
      managers: () => registry?.list() ?? [], emit: (e) => subscribers.emit(e), claudeBin, settings, log, installs: () => installs, ...o.brain,
    });

    const notify = (kind: NotifyKind, managerId: string) => {
      if (!settings.notifyCommand || subscribers.has(managerId)) return;
      const rec = registry?.list().find((m) => m.id === managerId);
      void runNotify(settings.notifyCommand, { kind, managerId, title: rec ? basename(rec.cwd) : "claude-manager" })
        .then((r) => !r.ok && log(`notify ${kind} for ${managerId}: ${r.error}`));
    };
    const vaultCopy = (id: string) => {
      try {
        copyIncremental(id);
      } catch (err) {
        log(`vault copy of ${id} failed: ${msg(err)}`);
      }
    };
    const onEvent = (e: HostEvent) => {
      subscribers.emit(e);
      brain.onEvent(e);
      if (e.type === "approval") notify("approval", e.managerId);
      if (e.type === "ev" && (e.ev as UiEvent).type === "turn_end") {
        vaultCopy(e.managerId);
        notify("turn_end", e.managerId);
      }
    };
    // The claude version is read once; the policy record is re-read on the vault tick. Both stay cached between.
    const facts: HostFacts = { claudeVersion: null, policyInstalled: true, crashMaxResumes: settings.crashMaxResumes };
    void (o.claudeVersion ?? readClaudeVersion)().then((v) => void (facts.claudeVersion = v)).catch((err: unknown) => log(`claude version unknown: ${msg(err)}`));
    const refreshPolicy = () => readPolicyInstalled().then((v) => void (facts.policyInstalled = v)).catch((err: unknown) => log(`policy install unknown: ${msg(err)}`));
    void refreshPolicy();
    const healthOf = (rec: ManagerRecord): Warning[] => health(rec, healthContext(rec, facts, Date.now(), brain.healthFacts(rec)));

    const restore = (id: string) => {
      const r = vaultRestore(id);
      if (r.startsWith("restored")) log(`vault: ${r} ${id}`);
      return r;
    };
    // A broken state.json never stops the host: it is saved aside and the managers come back from owned.json.
    const hostWarnings: Warning[] = [];
    const loaded = o.registry?.state ? null : loadStateOrRecover(() => rebuildFromOwned({ now: new Date(), log }));
    if (loaded?.corrupt) hostWarnings.push(stateCorruptWarning(loaded.corrupt));
    const reg = (registry = new ManagerRegistry({
      claudeBin, approvals, settings, onEvent, log, loadSnapshot, restore: (id) => restore(id).startsWith("restored"),
      firstTurn: (rec, text) => brain.firstTurn(rec, text), addDirs: (rec) => brain.addDirs(rec),
      ...(loaded ? { state: loaded.state } : {}), ...o.registry,
    }));
    if (reg.bootOrphans.length) hostWarnings.push(orphansWarning(reg.bootOrphans.length));
    // Without `claude agents` a resume is still refused at spawn when the session runs in the background (spike F13).
    const agents = o.agents ?? (() => runAgents(claudeBin).catch((err: unknown) => (log(`claude agents unavailable: ${msg(err)}`), null)));

    // A manager that was working when the previous host died: suspended, resumed on the next message with the note.
    markHostRestarts(reg);
    reg.onChildExit((m) => (vaultCopy(m.id), brain.onExit(m)));
    brain.start();
    const pushHealth = (rec: ManagerRecord) => subscribers.emit({ type: "health", managerId: rec.id, health: healthOf(rec) });
    const resumer = new CrashResumer({ registry: reg, settings, pushHealth, notify, log });

    const timers = [
      setInterval(() => void reg.reapTick().catch((err: unknown) => log(`idle reap failed: ${msg(err)}`)), REAP_INTERVAL_MS),
      setInterval(() => {
        reg.list().filter((m) => m.pid !== null).forEach((m) => vaultCopy(m.id));
        void refreshPolicy();
        void refreshInstalls();
      }, VAULT_COPY_INTERVAL_MS),
    ];
    const policy = policyHandlers({ loadConfig, send: (id, text) => reg.send(id, text, crypto.randomUUID()), onEvent, notify, log, ...o.policy });
    const dispatch = buildHandlers({
      registry: reg, approvals, subscribers, restore, health: healthOf, crashNote: (id) => reg.status(id).manager.note ?? null, agents,
      brain: { status: (rec) => brain.status(rec), takeover: (old, id) => brain.takeover(old, id) },
    });
    const dismiss: HostHandler<"health.dismiss"> = (args) => {
      const i = hostWarnings.findIndex((w) => w.code === args.code);
      if (i >= 0) hostWarnings.splice(i, 1);
      return { dismissed: i >= 0 };
    };
    return {
      handlers: { ...dispatch, ...policy, ...brain.handlers(), "health.dismiss": dismiss },
      managers: () => reg.list(),
      health: () => hostWarnings,
      onShutdown: async () => {
        for (const t of timers) clearInterval(t);
        resumer.dispose();
        brain.dispose();
        approvals.dispose();
        await reg.stopAll();
      },
    };
  });
}
