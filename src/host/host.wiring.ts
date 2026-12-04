import { basename } from "node:path";
import { CliError } from "../cli.error.ts";
import { MANAGERS_DEFAULTS, managersSettings, type ManagersSettings } from "../config/config.managers.ts";
import { smartSettings } from "../config/config.smart.ts";
import { loadConfig, loadConfigSync } from "../config/config.store.ts";
import { modSpawnExtras } from "../mod/mod.install.ts";
import { writeModState, type ModState } from "../mod/mod.state.ts";
import { loadManifest, type InstallRecord } from "../install/install.manifest.ts";
import { loadSnapshot } from "../commands/hook.snapshot.blocks.ts";
import { Approvals } from "./approvals.ts";
import type { UiEvent } from "./chat.events.ts";
import { rebuildFromOwned } from "./crash.recovery.ts";
import { AutopilotWake } from "./autopilot.wake.ts";
import { CrashResumer, markHostRestarts } from "./crash.resume.ts";
import { rebaseDue } from "../jobs/job.store.ts";
import { JOB_INTERVAL_MS, jobTick } from "./job.tick.ts";
import { MARKET_REFRESH_INTERVAL_MS, marketRefreshTick } from "./market.refresh.tick.ts";
import { health, orphansWarning, stateCorruptWarning, type Warning } from "./health.ts";
import { healthContext, type HostFacts } from "./health.context.ts";
import { CLAUDE_VERSION_REFRESH_MS, updateClaude, versionOf, type ClaudeRun, type ClaudeUpdateResult } from "./claude.update.ts";
import { HostBrain, type HostBrainDeps } from "./host.brain.ts";
import { budgetHealth, budgetStatePath, HostBudget } from "./host.budget.ts";
import { roleDefaultModel } from "./host.model.verbs.ts";
import type { DaemonOptions } from "./host.daemon.ts";
import { buildHandlers, Subscribers } from "./host.dispatch.ts";
import { HostGrants } from "./host.grants.ts";
import { policyHandlers, type PolicyDeps } from "./host.policy.ts";
import type { HostHandler } from "./host.socket.ts";
import { hostLog, loadStateOrRecover } from "./host.state.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import { runAgents, type ContinueDeps } from "./manager.continue.ts";
import { ManagerRegistry, type RegistryDeps } from "./manager.registry.ts";
import { DEFAULT_CLAUDE_BIN } from "./manager.spawn.ts";
import { managerMode } from "../policy/preset.facts.ts";
import { BEAT_SWEEP_MS, beatSessions } from "../policy/heartbeat.ts";
import { stallTicker, STALL_INTERVAL_MS } from "./workers.stall.ts";
import { notifyDueReminders, runNotify, type NotifyKind } from "./notify.ts";
import { scanLiveClaudes } from "../managers/live.claudes.scan.ts";
import { sweepUploads, UPLOAD_SWEEP_MS } from "./chat.attachments.ts";
import { changesHandlers } from "./host.changes.verbs.ts";
import { Projects } from "./shadow.project.ts";
import { ChangeTracker } from "./shadow.track.ts";
import { copyIncremental, restore as vaultRestore } from "./vault.ts";

// `host serve` wiring: the registry, subscribers, brain, crash resumer, timers and verbs behind the daemon's socket.

/** Idle-reap check and vault copy of running managers (PLAN/10 §5.4, §7.2). */
export const REAP_INTERVAL_MS = 60_000;
export const VAULT_COPY_INTERVAL_MS = 60_000;
/** How often due reminders are swept; each newly due one notifies the owner once. */
export const REMINDER_INTERVAL_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface ManagerHostOptions {
  /** Defaults to config.json's managers settings. */
  settings?: ManagersSettings;
  /** test-only: registry overrides (claudeBin, env, timeouts, spawn). */
  registry?: Partial<RegistryDeps>;
  /** test-only: replaces the `claude --version` read (at start and on every refresh). */
  claudeVersion?: () => Promise<string | null>;
  /** test-only: how often the version is re-read (default CLAUDE_VERSION_REFRESH_MS). */
  claudeVersionRefreshMs?: number;
  /** test-only: replaces the spawn behind `claude update` and the version reads it makes. */
  claudeRun?: ClaudeRun;
  /** test-only: policy-request overrides (apply, loadConfig, audit). */
  policy?: Partial<PolicyDeps>;
  /** test-only: replaces `claude agents --json` for `continue`. */
  agents?: ContinueDeps["agents"];
  /** test-only: brain overrides (summarize, installs, queue file, clock). */
  brain?: Partial<HostBrainDeps>;
  /** test-only: replaces the install manifest read (boot and the vault tick). */
  loadInstalls?: () => Promise<InstallRecord[]>;
  /** test-only: replaces the mod state file write. */
  writeModState?: (s: ModState) => void;
}

/** The smart-settings warnings last logged by `modBase`; the same set is not logged again on every write. */
let loggedWarnings = "";

/** The config part of the mod state; read fresh on every write. Its config warnings are logged only when they change. */
function modBase(): Pick<ModState, "routing" | "planGuard" | "tiers"> {
  const config = loadConfigSync();
  const { settings, warnings, notices } = smartSettings(config);
  const lines = [...warnings, ...notices];
  const key = lines.join("\n");
  if (key !== loggedWarnings) for (const w of lines) hostLog(`config: ${w}`);
  loggedWarnings = key;
  return { routing: settings.routing, planGuard: settings.planGuard, tiers: config.tiers };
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

/**
 * Builds the manager host's daemon options. The install manifest is read before the socket opens: the first turn's
 * brain injection depends on it (SessionStart hook or prepended summary), so an early `start` can't get both.
 */
export async function wireManagerHost(o: ManagerHostOptions = {}): Promise<DaemonOptions> {
  const settings = o.settings ?? loadSettings();
  const log = hostLog;
  const approvals = new Approvals({ timeoutMin: settings.approvalTimeoutMin });
  approvals.onAuditError = log;
  const subscribers = new Subscribers();
  let registry: ManagerRegistry | undefined;
  const claudeBin = o.registry?.claudeBin ?? [process.env.CLAUDE_MANAGER_CLAUDE_BIN || DEFAULT_CLAUDE_BIN];
  let installs: InstallRecord[] = [];
  const readInstalls = o.loadInstalls ?? (() => loadManifest().then((m) => Object.values(m.installs)));
  const refreshInstalls = () => readInstalls().then((v) => void (installs = v)).catch((err: unknown) => log(`install manifest unknown: ${msg(err)}`));
  await refreshInstalls();
  const brain = new HostBrain({
    managers: () => registry?.list() ?? [], emit: (e) => subscribers.emit(e), claudeBin, settings, log, installs: () => installs, ...o.brain,
  });

  const notify = (kind: NotifyKind, managerId: string) => {
    if (!settings.notifyCommand || subscribers.has(managerId)) return;
    const rec = registry?.list().find((m) => m.id === managerId);
    void runNotify(settings.notifyCommand, { kind, managerId, title: rec ? basename(rec.cwd) : "claude-manager" })
      .then((r) => !r.ok && log(`notify ${kind} for ${managerId}: ${r.error}`));
  };
  /** The Claude session a manager runs now: after `/clear` it is `sessionId`, not the record's `id`. */
  const sessionOf = (id: string) => {
    const rec = registry?.list().find((m) => m.id === id);
    return rec?.sessionId ?? id;
  };
  const vaultCopy = (id: string) => {
    try {
      copyIncremental(sessionOf(id));
    } catch (err) {
      log(`vault copy of ${id} failed: ${msg(err)}`);
    }
  };
  let budget: HostBudget | undefined;
  const projects = new Projects({ log });
  const tracker = new ChangeTracker({ projects, log, emit: (managerId, entry) => subscribers.emit({ type: "ev", managerId, ev: { type: "changes", entry } satisfies UiEvent }) });
  const onEvent = (e: HostEvent) => {
    subscribers.emit(e);
    tracker.onEvent(e);
    brain.onEvent(e);
    budget?.onEvent(e);
    if (e.type === "approval") notify("approval", e.managerId);
    if (e.type === "ev" && (e.ev as UiEvent).type === "turn_end") {
      vaultCopy(e.managerId);
      notify("turn_end", e.managerId);
    }
  };
  // The claude version is read at start, every CLAUDE_VERSION_REFRESH_MS and right after `claude.update`: an update made
  // while the host runs must clear the `claude-outdated` warning without a host restart.
  const facts: HostFacts = { claudeVersion: null, crashMaxResumes: settings.crashMaxResumes };
  const readVersion = o.claudeVersion ?? (() => versionOf(claudeBin, o.claudeRun));
  const setVersion = (v: string | null) => {
    if (v === facts.claudeVersion) return;
    facts.claudeVersion = v;
    registry?.list().forEach((m) => pushHealth(m));
  };
  const refreshVersion = () => readVersion().then(setVersion).catch((err: unknown) => log(`claude version unknown: ${msg(err)}`));
  void refreshVersion();
  let updating: Promise<ClaudeUpdateResult> | null = null;
  const claudeUpdate = () => {
    if (updating) throw new CliError("claude update is already running", 1, "conflict");
    updating = updateClaude({ claudeBin, before: facts.claudeVersion, ...(o.claudeRun ? { run: o.claudeRun } : {}) })
      .then(async (r) => (await refreshVersion(), r))
      .finally(() => void (updating = null));
    return updating;
  };
  const healthOf = (rec: ManagerRecord): Warning[] => [...health(rec, healthContext(rec, facts, Date.now(), brain.healthFacts(rec))), ...budgetHealth(rec)];
  const pushHealth = (rec: ManagerRecord) => subscribers.emit({ type: "health", managerId: rec.id, health: healthOf(rec) });

  const restore = (id: string) => {
    const r = vaultRestore(sessionOf(id));
    if (r.startsWith("restored")) log(`vault: ${r} ${id}`);
    return r;
  };
  // A broken state.json never stops the host: it is saved aside and the managers come back from owned.json.
  const hostWarnings: Warning[] = [];
  const dismiss = ({ code }: { code: string }) => {
    const i = hostWarnings.findIndex((w) => w.code === code);
    if (i >= 0) hostWarnings.splice(i, 1);
    return { dismissed: i >= 0 };
  };
  const loaded = o.registry?.state ? null : loadStateOrRecover(() => rebuildFromOwned({ now: new Date(), log }));
  if (loaded?.corrupt) hostWarnings.push(stateCorruptWarning(loaded.corrupt));
  // Before each spawn: the mod state (so the new session's plan guard has its model) and the mod's dir and env.
  const mod = async () => {
    budget?.writeMod();
    const config = loadConfigSync();
    return modSpawnExtras(smartSettings(config).settings, config.tiers, { log, ...(o.claudeVersion ? { runVersion: o.claudeVersion } : {}) });
  };
  const permissionMode = (rec: ManagerRecord) => {
    try {
      return managerMode(rec.cwd, loadConfigSync().policy);
    } catch (err) {
      return void log(`manager ${rec.id}: preset unreadable, starting in the default mode: ${msg(err)}`);
    }
  };
  const reg = (registry = new ManagerRegistry({
    permissionMode, claudeBin,approvals, settings, onEvent, log, loadSnapshot, restore: (id) => restore(id).startsWith("restored"),
    firstTurn: (rec, text) => brain.firstTurn(rec, text), beforeTurn: (rec, uuid) => tracker.beforeTurn(rec, uuid), addDirs: (rec) => brain.addDirs(rec),
    budget: { remainingUsd: (id) => budget?.remainingUsd(id) ?? null }, mod,
    ...(loaded ? { state: loaded.state } : {}), ...o.registry,
  }));
  budget = new HostBudget({ reg, log, onEvent: (e) => subscribers.emit(e), writeModState: o.writeModState ?? writeModState, modBase,
    defaultModel: (rec) => roleDefaultModel(loadConfigSync(), rec), statePath: budgetStatePath(),
    notice: (code, message) => { if (!hostWarnings.some((w) => w.code === code)) hostWarnings.push({ code, severity: "info", message, primaryAction: { label: "Dismiss", verb: "health.dismiss", args: { code } } }); },
    withdraw: (code) => void dismiss({ code }),
  });
  budget.writeMod();
  if (reg.bootOrphans.length) hostWarnings.push(orphansWarning(reg.bootOrphans.length));
  // Without `claude agents` a resume is still refused at spawn when the session runs in the background (spike F13).
  // `claude agents` is the first answer; the process-table scan (what the dashboard trusts) is the second, so a session nobody holds is
  // resumable even where `claude agents` is missing. Only when both fail does the 10-minute quiet rule stand in.
  const agents = o.agents ?? (() => runAgents(claudeBin).catch((err: unknown) => {
    log(`claude agents unavailable (${msg(err)}); scanning the process table`);
    return scanLiveClaudes().catch((scanErr: unknown) => (log(`process scan unavailable: ${msg(scanErr)}`), null));
  }));

  // A manager that was working when the previous host died: suspended, resumed with the note on the next message (or by autopilot).
  markHostRestarts(reg);
  reg.onChildExit((m) => (vaultCopy(m.id), brain.onExit(m)));
  brain.start();
  const paused = (id: string) => budget?.paused(id) ?? false;
  const resumer = new CrashResumer({ registry: reg, settings, pushHealth, notify, log, paused });
  // Autopilot: the managers marked above are resumed 30 s after boot; crash loops retry after a cool-down; due project reminders wake their manager.
  const wake = new AutopilotWake({ registry: reg, resumer, log, paused });
  wake.start();

  // No catch-up: jobs that came due while the host was down wait for their next slot.
  void rebaseDue().catch((err: unknown) => log(`jobs: rebase after boot failed: ${msg(err)}`));
  const stall = stallTicker({
    managers: () => reg.list().filter((m) => m.pid !== null).map((m) => m.id),
    live: (id) => new Set(reg.workerControl(id).workers.list().filter((w) => w.agentId && ["running", "stopping"].includes(w.status)).map((w) => w.agentId!)),
    note: (id, text) => reg.workerControl(id).note(text),
    sweep: (now) => void beatSessions(BEAT_SWEEP_MS, now, true),
    log,
  });
  sweepUploads(log);
  const timers = [
    setInterval(() => sweepUploads(log), UPLOAD_SWEEP_MS),
    setInterval(() => void refreshVersion(), o.claudeVersionRefreshMs ?? CLAUDE_VERSION_REFRESH_MS),
    setInterval(() => void stall().catch((err: unknown) => log(`stall tick failed: ${msg(err)}`)), STALL_INTERVAL_MS),
    setInterval(() => void reg.reapTick().catch((err: unknown) => log(`idle reap failed: ${msg(err)}`)), REAP_INTERVAL_MS),
    setInterval(() => void notifyDueReminders(settings.notifyCommand, log).then((fired) => wake.reminders(fired))
      .catch((err: unknown) => log(`reminder wake failed: ${msg(err)}`)), REMINDER_INTERVAL_MS),
    setInterval(() => void jobTick({
      registry: reg, log, loadConfig, budgetPaused: () => budget?.paused(null) ?? false,
      sessionSpendUsd: (id) => budget?.current()?.perManager[id]?.spentTodayUsd ?? null,
      notify: (text) => void runNotify(settings.notifyCommand, { kind: "job", managerId: "jobs", title: text }).then((r) => !r.ok && log(`notify job: ${r.error}`)),
    }), JOB_INTERVAL_MS),
    setInterval(() => void marketRefreshTick({
      log, notify: (text) => void runNotify(settings.notifyCommand, { kind: "market", managerId: "market", title: text }).then((r) => !r.ok && log(`notify market: ${r.error}`)),
    }), MARKET_REFRESH_INTERVAL_MS),
    setInterval(() => {
      reg.list().filter((m) => m.pid !== null).forEach((m) => vaultCopy(m.id));
      void refreshInstalls();
    }, VAULT_COPY_INTERVAL_MS),
  ];
  // The owner's policy answer skips the budget gate: it is the owner's own turn. A budget-paused manager gets only that
  // turn: `HostBudget.onEvent` stops it again once it is quiet (deliver holds the writer lock from spawn to send).
  const policy = policyHandlers({ loadConfig, send: (id, text) => reg.send(id, text, crypto.randomUUID()), onEvent, notify, log, ...o.policy });
  let shuttingDown = false;
  const grants = new HostGrants({ loadConfig, managers: () => reg.list().map((m) => m.id), agentOf: (id) => reg.list().find((m) => m.id === id)?.agent, emit: (e) => subscribers.emit(e), log });
  const dispatch = buildHandlers({
    registry: reg, approvals, subscribers, restore, health: healthOf, crashNote: (id) => reg.status(id).manager.note ?? null, agents,
    brain: { status: (rec) => brain.status(rec), takeover: (old, id) => brain.takeover(old, id), forget: (id) => brain.forget(id) }, budget, grants, loadConfig, changes: { handlers: () => changesHandlers(projects, log) },
    stopping: () => shuttingDown, log,
  });
  return {
    handlers: { ...dispatch, ...policy, ...brain.handlers(), "health.dismiss": dismiss, "claude.update": claudeUpdate },
    managers: () => reg.list(),
    health: () => hostWarnings,
    onStopping: () => void (shuttingDown = true),
    // Closing first: the children stopped below must start no crash resume and no exit checkpoint. The brain's timers
    // go last, once no exit can queue anything.
    onShutdown: async () => {
      for (const t of timers) clearInterval(t);
      resumer.dispose();
      wake.dispose();
      brain.beginClose();
      approvals.dispose();
      await reg.stopAll();
      brain.dispose();
    },
  };
}
