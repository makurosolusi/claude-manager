import { existsSync, readFileSync, rmSync } from "node:fs";
import { basename } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { MANAGERS_DEFAULTS, managersSettings, type ManagersSettings } from "../config/config.managers.ts";
import { loadConfig, loadConfigSync } from "../config/config.store.ts";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { Approvals } from "./approvals.ts";
import type { UiEvent } from "./chat.events.ts";
import { classify, crashHistory, crashNote, ringFacts } from "./crash.recovery.ts";
import { health, type Warning } from "./health.ts";
import { healthContext, readClaudeVersion, readPolicyInstalled, type HostFacts } from "./health.context.ts";
import { pingHost } from "./host.client.ts";
import { buildHandlers, Subscribers } from "./host.dispatch.ts";
import { ensureHostDir, hostPidPath, hostServeLockPath, hostSockPath } from "./host.paths.ts";
import { policyHandlers, type PolicyDeps } from "./host.policy.ts";
import { serveHost, type HostHandlers } from "./host.socket.ts";
import { flushState, hostLog, loadState, removePidIf, writePid } from "./host.state.ts";
import type { HostEvent, ManagerRecord, PingResult } from "./host.types.ts";
import { runAgents, type ContinueDeps } from "./manager.continue.ts";
import { ManagerRegistry, type RegistryDeps } from "./manager.registry.ts";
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
  const boot = loadState();
  let opts: DaemonOptions = typeof input === "function" ? {} : input;
  const managers = () => (opts.managers ?? (() => boot.managers))();
  const ping = (): PingResult => ({
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    uptimeMs: Date.now() - startedAt.getTime(),
    managers: managers().length,
    version: pkg.version,
  });

  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  let stopping: Promise<void> | null = null;
  let server: ReturnType<typeof serveHost> | undefined;

  const shutdown = (why: string) =>
    (stopping ??= (async () => {
      hostLog(`stopping: ${why}`);
      try {
        await opts.onShutdown?.();
      } finally {
        flushState();
        server?.stop();
        removePidIf(process.pid);
        hostLog("stopped");
        resolveClosed();
      }
    })());

  await withFileLock(hostServeLockPath(), async () => {
    const live = await pingHost({ timeoutMs: PROBE_TIMEOUT_MS });
    if (live) throw new CliError(`claude-manager host is already running (pid ${live.pid})`, 1, "conflict");
    rmSync(hostPidPath(), { force: true });
    if (typeof input === "function") opts = input();
    const handlers: HostHandlers = {
      list: () => ({ managers: managers() }),
      ...opts.handlers,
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
    const notes = new Map<string, string>();
    let registry: ManagerRegistry | undefined;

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
    const healthOf = (rec: ManagerRecord): Warning[] => health(rec, healthContext(rec, facts));

    const restore = (id: string) => {
      const r = vaultRestore(id);
      if (r.startsWith("restored")) log(`vault: ${r} ${id}`);
      return r;
    };
    const claudeBin = o.registry?.claudeBin ?? [process.env.CLAUDE_MANAGER_CLAUDE_BIN || "claude"];
    const reg = (registry = new ManagerRegistry({
      claudeBin, approvals, settings, onEvent, log, loadSnapshot, restore: (id) => restore(id).startsWith("restored"), ...o.registry,
    }));
    // Without `claude agents` a resume is still refused at spawn when the session runs in the background (spike F13).
    const agents = o.agents ?? (() => runAgents(claudeBin).catch((err: unknown) => (log(`claude agents unavailable: ${msg(err)}`), null)));

    // A manager that was working when the previous host died: mark it, keep it suspended, resume on the next message.
    const at = new Date().toISOString();
    for (const [id, was] of reg.bootStatus) {
      if (was !== "working") continue;
      const reason = classify(null, { turnRunning: true, openCalls: [], pendingApprovals: 0 });
      reg.recordExit(id, { exit: { code: null, signal: null, at, reason, detail: "the host stopped while it was working" }, status: "suspended" });
    }

    // No automatic mid-turn resume in v0.6.0 (v0.6.1); an idle crash resumes on the next send.
    reg.onChildExit((m, exit, info) => {
      vaultCopy(m.id);
      const base = m.exit;
      if (!base || base.reason === "owner" || base.reason === "reaped") return;
      let reason = classify(exit, { turnRunning: info.turnOpen, openCalls: info.openCalls, pendingApprovals: info.pendingApprovals, ...ringFacts(info.ring.snapshot()) });
      if (reason === "owner") return void reg.recordExit(m.id, { exit: { ...base, reason }, status: "suspended" });
      if (reason === "bg-session") return;
      let restarts = m.restarts;
      if (reason === "crash" || reason === "crash-unsafe") {
        const h = crashHistory(m.restarts, Date.now(), settings);
        restarts = h.restarts;
        if (h.loop) reason = "crash-loop";
        notes.set(m.id, crashNote(info.ring));
      }
      const idle = reason === "crash" && !info.turnOpen;
      const rec = reg.recordExit(m.id, { exit: { ...base, reason }, restarts, status: idle ? "suspended" : "exited" });
      subscribers.emit({ type: "health", managerId: m.id, health: healthOf(rec) });
      notify(reason === "crash-loop" ? "crash_loop" : "crash", m.id);
    });

    const timers = [
      setInterval(() => void reg.reapTick().catch((err: unknown) => log(`idle reap failed: ${msg(err)}`)), REAP_INTERVAL_MS),
      setInterval(() => {
        reg.list().filter((m) => m.pid !== null).forEach((m) => vaultCopy(m.id));
        void refreshPolicy();
      }, VAULT_COPY_INTERVAL_MS),
    ];
    const policy = policyHandlers({ loadConfig, send: (id, text) => reg.send(id, text, crypto.randomUUID()), onEvent, notify, log, ...o.policy });
    const dispatch = buildHandlers({
      registry: reg, approvals, subscribers, restore, health: healthOf, crashNote: (id) => notes.get(id) ?? null, agents,
    });
    return {
      handlers: { ...dispatch, ...policy },
      managers: () => reg.list(),
      onShutdown: async () => {
        for (const t of timers) clearInterval(t);
        approvals.dispose();
        await reg.stopAll();
      },
    };
  });
}
