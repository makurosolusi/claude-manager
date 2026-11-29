import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { MANAGERS_DEFAULTS, managersSettings, type ManagersSettings } from "../config/config.managers.ts";
import { smartSettings } from "../config/config.smart.ts";
import { loadConfig, loadConfigSync } from "../config/config.store.ts";
import { modSpawnExtras } from "../mod/mod.install.ts";
import { writeModState, type ModState } from "../mod/mod.state.ts";
import { loadManifest, type InstallRecord } from "../install/install.manifest.ts";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import { Approvals } from "./approvals.ts";
import { ApprovalTriager, triageStats, type TriageDeps } from "./approvals.triage.ts";
import type { UiEvent } from "./chat.events.ts";
import { rebuildFromOwned } from "./crash.recovery.ts";
import { CrashResumer, markHostRestarts } from "./crash.resume.ts";
import { health, orphansWarning, stateCorruptWarning, type Warning } from "./health.ts";
import { healthContext, readClaudeVersion, readPolicyInstalled, type HostFacts } from "./health.context.ts";
import { HostBrain, type HostBrainDeps } from "./host.brain.ts";
import { budgetHealth, budgetStatePath, HostBudget } from "./host.budget.ts";
import { roleDefaultModel } from "./host.model.verbs.ts";
import type { DaemonOptions } from "./host.daemon.ts";
import { buildHandlers, Subscribers } from "./host.dispatch.ts";
import { HostGrants } from "./host.grants.ts";
import { liftRestoreTick } from "./host.orders.ts";
import { policyHandlers, type PolicyDeps } from "./host.policy.ts";
import type { HostHandler } from "./host.socket.ts";
import { hostLog, loadStateOrRecover } from "./host.state.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import { runAgents, type ContinueDeps } from "./manager.continue.ts";
import { ManagerRegistry, type RegistryDeps } from "./manager.registry.ts";
import { DEFAULT_CLAUDE_BIN } from "./manager.spawn.ts";
import { runNotify, type NotifyKind } from "./notify.ts";
import { copyIncremental, restore as vaultRestore } from "./vault.ts";

// `host serve` wiring: the registry, subscribers, brain, crash resumer, timers and verbs behind the daemon's socket.

/** Idle-reap check and vault copy of running managers (PLAN/10 §5.4, §7.2). */
export const REAP_INTERVAL_MS = 60_000;
export const VAULT_COPY_INTERVAL_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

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
  /** test-only: replaces the install manifest read (boot and the vault tick). */
  loadInstalls?: () => Promise<InstallRecord[]>;
  /** test-only: replaces the mod state file write. */
  writeModState?: (s: ModState) => void;
  /** test-only: triage overrides (the model call, settings, audit). */
  triage?: Partial<TriageDeps>;
}

/** The smart-settings warnings last logged by `modBase`; the same set is not logged again on every write. */
let loggedWarnings = "";

/** The config part of the mod state; read fresh on every write. Its config warnings are logged only when they change. */
function modBase(): Pick<ModState, "routing" | "planGuard" | "tiers" | "triage"> {
  const config = loadConfigSync();
  const { settings, warnings } = smartSettings(config);
  const key = warnings.join("\n");
  if (key !== loggedWarnings) for (const w of warnings) hostLog(`config: ${w}`);
  loggedWarnings = key;
  return { routing: settings.routing, planGuard: settings.planGuard, tiers: config.tiers, triage: settings.triage.mode };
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
  const vaultCopy = (id: string) => {
    try {
      copyIncremental(id);
    } catch (err) {
      log(`vault copy of ${id} failed: ${msg(err)}`);
    }
  };
  let budget: HostBudget | undefined;
  const onEvent = (e: HostEvent) => {
    subscribers.emit(e);
    brain.onEvent(e);
    budget?.onEvent(e);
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
  const healthOf = (rec: ManagerRecord): Warning[] => [...health(rec, healthContext(rec, facts, Date.now(), brain.healthFacts(rec))), ...budgetHealth(rec)];

  const restore = (id: string) => {
    const r = vaultRestore(id);
    if (r.startsWith("restored")) log(`vault: ${r} ${id}`);
    return r;
  };
  // A broken state.json never stops the host: it is saved aside and the managers come back from owned.json.
  const hostWarnings: Warning[] = [];
  const loaded = o.registry?.state ? null : loadStateOrRecover(() => rebuildFromOwned({ now: new Date(), log }));
  if (loaded?.corrupt) hostWarnings.push(stateCorruptWarning(loaded.corrupt));
  // Before each spawn: the mod state (so the new session's plan guard has its model) and the mod's dir and env.
  const mod = async () => {
    budget?.writeMod();
    const config = loadConfigSync();
    return modSpawnExtras(smartSettings(config).settings, config.tiers, { log, ...(o.claudeVersion ? { runVersion: o.claudeVersion } : {}) });
  };
  const reg = (registry = new ManagerRegistry({
    claudeBin, approvals, settings, onEvent, log, loadSnapshot, restore: (id) => restore(id).startsWith("restored"),
    firstTurn: (rec, text) => brain.firstTurn(rec, text), addDirs: (rec) => brain.addDirs(rec),
    budget: { remainingUsd: (id) => budget?.remainingUsd(id) ?? null }, mod,
    ...(loaded ? { state: loaded.state } : {}), ...o.registry,
  }));
  budget = new HostBudget({ reg, log, onEvent: (e) => subscribers.emit(e), writeModState: o.writeModState ?? writeModState, modBase,
    defaultModel: (rec) => roleDefaultModel(loadConfigSync(), rec), statePath: budgetStatePath(),
  });
  budget.writeMod();
  // Triage (PLAN/15 §5.1) hooks `approvals.onPending`; settings are re-read per step, so `off` stops it at once.
  // Its verdict events go to subscribers only: the approval itself already notified the owner.
  // ponytail: triage spend is logged, not counted in the budget (no host-side spend sink yet); add one if it matters.
  const triager = new ApprovalTriager({
    approvals, settings: () => smartSettings(loadConfigSync()).settings.triage, loadSnapshot, onEvent: (e) => subscribers.emit(e), claudeBin: claudeBin[0]!,
    onSpend: (usd, model) => log(`triage: spent $${usd.toFixed(4)} on ${model}`), log, ...o.triage,
  });
  if (reg.bootOrphans.length) hostWarnings.push(orphansWarning(reg.bootOrphans.length));
  // Without `claude agents` a resume is still refused at spawn when the session runs in the background (spike F13).
  const agents = o.agents ?? (() => runAgents(claudeBin).catch((err: unknown) => (log(`claude agents unavailable: ${msg(err)}`), null)));

  // A manager that was working when the previous host died: suspended, resumed on the next message with the note.
  markHostRestarts(reg);
  reg.onChildExit((m) => (vaultCopy(m.id), brain.onExit(m)));
  brain.start();
  const pushHealth = (rec: ManagerRecord) => subscribers.emit({ type: "health", managerId: rec.id, health: healthOf(rec) });
  const resumer = new CrashResumer({ registry: reg, settings, pushHealth, notify, log, paused: (id) => budget?.paused(id) ?? false });

  const restoreLift = liftRestoreTick({ log });
  const timers = [
    setInterval(() => void reg.reapTick().catch((err: unknown) => log(`idle reap failed: ${msg(err)}`)), REAP_INTERVAL_MS),
    setInterval(() => {
      reg.list().filter((m) => m.pid !== null).forEach((m) => vaultCopy(m.id));
      void refreshPolicy();
      void restoreLift();
      void refreshInstalls();
    }, VAULT_COPY_INTERVAL_MS),
  ];
  // The owner's policy answer skips the budget gate: it is the owner's own turn. A budget-paused manager gets only that
  // turn: `HostBudget.onEvent` stops it again once it is quiet (deliver holds the writer lock from spawn to send).
  const policy = policyHandlers({ loadConfig, send: (id, text) => reg.send(id, text, crypto.randomUUID()), onEvent, notify, log, ...o.policy });
  let shuttingDown = false;
  const grants = new HostGrants({ loadConfig, managers: () => reg.list().map((m) => m.id), emit: (e) => subscribers.emit(e), log });
  const dispatch = buildHandlers({
    registry: reg, approvals, subscribers, restore, health: healthOf, crashNote: (id) => reg.status(id).manager.note ?? null, agents,
    brain: { status: (rec) => brain.status(rec), takeover: (old, id) => brain.takeover(old, id), forget: (id) => brain.forget(id) }, budget, grants,
    stopping: () => shuttingDown, log,
  });
  const dismiss: HostHandler<"health.dismiss"> = (args) => {
    const i = hostWarnings.findIndex((w) => w.code === args.code);
    if (i >= 0) hostWarnings.splice(i, 1);
    return { dismissed: i >= 0 };
  };
  return {
    handlers: { ...dispatch, ...policy, ...brain.handlers(), "health.dismiss": dismiss, "triage.stats": () => ({ ...triageStats(), today: triager.today() }) },
    managers: () => reg.list(),
    health: () => hostWarnings,
    onStopping: () => void (shuttingDown = true),
    // Closing first: the children stopped below must start no crash resume and no exit checkpoint. The brain's timers
    // go last, once no exit can queue anything.
    onShutdown: async () => {
      for (const t of timers) clearInterval(t);
      resumer.dispose();
      brain.beginClose();
      approvals.dispose();
      await reg.stopAll();
      brain.dispose();
    },
  };
}
