import { MANAGERS_DEFAULTS, managersSettings, type ManagersSettings } from "../config/config.managers.ts";
import { smartSettings } from "../config/config.smart.ts";
import { persistMigrations } from "../config/config.migrate.run.ts";
import { loadConfig, loadConfigSync } from "../config/config.store.ts";
import { modSpawnExtras } from "../mod/mod.install.ts";
import { writeModState, type ModState } from "../mod/mod.state.ts";
import { loadManifest, type InstallRecord } from "../install/install.manifest.ts";
import { loadSnapshot } from "../commands/hook.snapshot.blocks.ts";
import { needsYouHandler } from "../browser/browser.attention.ts";
import { maskPaths } from "../server/privacy.state.ts";
import { toolboxHost } from "../toolbox/toolbox.host.ts";
import { TITLE_RANK } from "../server/chat.title.ts";
import { Approvals } from "./approvals.ts";
import type { UiEvent } from "./chat.events.ts";
import { rebuildFromOwned } from "./crash.recovery.ts";
import { AutopilotWake } from "./autopilot.wake.ts";
import { DriveWake } from "./drive.wake.ts";
import { CrashResumer, markHostRestarts } from "./crash.resume.ts";
import { hostSuspendWatch } from "./crash.cut.ts";
import { rebaseDue } from "../jobs/job.store.ts";
import { health, orphansWarning, stateCorruptWarning, unsentCount, type PrimaryAction, type Warning } from "./health.ts";
import type { SayFacts } from "../needs/needs.types.ts";
import { wireConnections, type ConnectionWiring } from "./connection.wiring.ts";
import { healthContext, type HostFacts } from "./health.context.ts";
import { hostAuthStatus } from "../claude/claude.auth.ts";
import { hostProjects } from "./host.projects.ts";
import type { ClaudeRun } from "./claude.update.ts";
import { afterClaudeCheck, HostClaudeVersion } from "./claude.version.host.ts";
import { HostBrain, type HostBrainDeps } from "./host.brain.ts";
import { goOnAfterPause } from "./budget.go.on.ts";
import { budgetHealth, budgetStatePath, HostBudget } from "./host.budget.ts";
import { roleDefaultModel } from "./host.model.verbs.ts";
import type { DaemonOptions } from "./host.daemon.ts";
import { buildHandlers, GLOBAL_FEED, Subscribers } from "./host.dispatch.ts";
import { HostGrants } from "./host.grants.ts";
import { policyHandlers, type PolicyDeps } from "./host.policy.ts";
import { flushState, hostLog, loadStateOrRecover, saveState } from "./host.state.ts";
import { migrateCallNamesToEnglish, migrateCallNamesToPeople } from "./manager.callname.migrate.ts";
import { nameAvoid } from "./manager.name.avoid.ts";
import type { BootReport } from "./host.handoff.types.ts";
import { runHandoffHooks, writeHandoffSummary } from "./host.restart.files.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import { runAgents, type ContinueDeps } from "./manager.continue.ts";
import { ManagerRegistry, type RegistryDeps } from "./manager.registry.ts";
import { DEFAULT_CLAUDE_BIN } from "./manager.spawn.ts";
import { managerMode, settingsMode } from "../policy/preset.facts.ts";
import { goOnInNew, settleHandOvers } from "./chat.next.ts";
import { anchorFor, requestOver } from "./task.mode.ts";
import { hostWatchDeps, watchdogTicker } from "../supervise/watchdog.tick.ts";
import { managerNotifier, runNotify } from "./notify.ts";
import { scanLiveClaudes } from "../managers/live.claudes.scan.ts";
import { sweepOrphanBlobs } from "../attachments/attachments.trash.ts";
import { sweepUploads, UPLOAD_TTL_MS } from "./chat.attachments.ts";
import { linkMovedChatsOnce } from "./chat.images.ts";
import { hostTimers } from "./host.timers.ts";
import { stopJobRuns } from "./job.light.ts";
import { changesHandlers } from "./host.changes.verbs.ts";
import { createAutoLinker } from "../nodes/nodes.autolink.ts";
import { startNodes, type NodesHost } from "../nodes/nodes.host.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { createLinkHub, linkVerbs } from "../messages/messages.link.ts";
import { startRemotes } from "../nodes/remotes.host.ts";
import { startFeedback } from "../feedback/feedback.host.ts";
import { withPeers } from "../peers/peers.host.ts";
import { hostChat } from "../peers/peers.wake.ts";
import { startDesk } from "../peers/peers.desk.ts";
import { onDirectoryChange } from "../peers/peers.directory.ts";
import { onReviewArrival } from "../peers/peers.thread.ts";
import { arrivalNotices, DASHBOARD_PORT, playRing, tabVisibility } from "./review.notice.ts";
import { onPeopleChange } from "../people/people.host.ts";
import { peopleNotices } from "../people/people.notice.ts";
import { FRESH_MS } from "../voice/voice.replies.ts";
import { inQuietHours, telegramSettings } from "../telegram/telegram.config.ts";
import { sleepingNow } from "../policy/policy.sleep.ts";
import { soundFor, soundSettingsOf } from "../sounds/sounds.config.ts";
import { soundVerbs } from "../sounds/sounds.frame.ts";
import type { SoundEvent } from "../sounds/sounds.types.ts";
import { createBurst, type Ring } from "../sounds/sounds.ring.ts";
import { startTasks } from "../tasks/tasks.host.ts";
import { rethinkHandlers } from "../rethink/rethink.host.ts";
import { reportProofs } from "../proofs/proofs.report.ts";
import { uncapture } from "../tasks/tasks.inbox.ts";
import { reopenAnsweredBy } from "../tasks/questions.store.ts";
import { startNotes } from "../notes/notes.host.ts";
import { startBoard } from "../board/board.host.ts";
import { NEEDS_TICK_MS, startNeeds, type Needs } from "../needs/needs.host.ts";
import { startNeedAsks, type NeedAsks } from "../needs/needs.ask.host.ts";
import { startSince } from "../since/since.host.ts";
import { startHabits } from "../habits/habits.host.ts";
import { configuredLanguage } from "../telegram/telegram.lang.ts";
import { startQuestions, type Questions } from "../tasks/questions.host.ts";
import { bootDashboardKey } from "../telegram/telegram.dashkey.ts";
import { awaitTelegramStop, originOrNull, startTelegram, turnOriginFor, type TelegramHost, type TelegramHostDeps } from "../telegram/telegram.host.ts";
import { markTick } from "./host.lag.ts";
import { recordingSteps, startRepliesFor, startVoiceFor, type StartVoiceFor } from "./host.voice.ts";
import { showVerbs } from "./host.show.ts"; import { centralVerbs } from "./central.ts";
import type { VoiceHost } from "../voice/voice.host.ts";
import { createEars, type Ears, type EarsDeps } from "../voice/voice.ears.ts"; import { readScreens } from "../voice/voice.viewed.ts"; import { addressBook } from "../server/own.computer.ts";
import { shellHandlers } from "./shells.host.ts";
import { sleepVerbs } from "./host.sleep.ts";
import { sleepNotifier } from "./sleep.notice.ts";
import { fsAlertListener } from "./fs.alert.ts";
import { fileOnNode } from "./connection.announce.ts";
import { onUnavailable } from "./fs.safe.ts";
import { fsVerbs } from "./host.fs.verbs.ts";
import { Projects } from "./shadow.project.ts";
import { ChangeTracker } from "./shadow.track.ts";
import { copyIncremental, restore as vaultRestore } from "./vault.ts";

// `host serve` wiring: the registry, subscribers, brain, crash resumer, timers and verbs behind the daemon's socket.

export { REAP_INTERVAL_MS, VAULT_COPY_INTERVAL_MS } from "./host.timers.ts";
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
  /** test-only: the other `claude` installs to scan (default: none when `claudeVersion` is injected, else PATH and the install folders). */
  claudeInstalls?: () => string[];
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
  /** test-only: replaces SHUTDOWN_STOP_TIMEOUT_MS. */
  shutdownTimeoutMs?: number;
  /** Awaited (up to HANDOFF_HOOK_TIMEOUT_MS) before a restart handoff, so work in flight (a poller's send) ends first. */
  handoffHooks?: (() => Promise<void>)[];
  /** test-only: the voice's token read and engine. */
  voice?: Pick<StartVoiceFor, "token" | "start">;
  /** test-only: this computer's addresses and the screens it watches. */
  ears?: Partial<Pick<EarsDeps, "own" | "screens">>;
  /** test-only: a fake Telegram (services, Bot API, settings). */
  telegram?: Partial<TelegramHostDeps>;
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
  // An old default that changed reads as unset (config.migrate.ts); record that once so a later deliberate choice of it sticks.
  if (!o.settings) await persistMigrations().catch((err: unknown) => log(`config: default migration not recorded: ${err instanceof Error ? err.message : String(err)}`));
  const approvals = new Approvals({ timeoutMin: settings.approvalTimeoutMin });
  approvals.onAuditError = log;
  const subscribers = new Subscribers();
  let registry: ManagerRegistry | undefined;
  // The bare name: each spawn resolves it live (config, CLAUDE_MANAGER_CLAUDE_BIN, PATH, known folders), so a later install is picked up.
  const claudeBin = o.registry?.claudeBin ?? [DEFAULT_CLAUDE_BIN];
  let installs: InstallRecord[] = [];
  const readInstalls = o.loadInstalls ?? (() => loadManifest().then((m) => Object.values(m.installs)));
  const refreshInstalls = () => readInstalls().then((v) => void (installs = v)).catch((err: unknown) => log(`install manifest unknown: ${msg(err)}`));
  await refreshInstalls();
  const brain = new HostBrain({
    managers: () => registry?.list() ?? [], emit: (e) => subscribers.emit(e), claudeBin, settings, log, installs: () => installs, pushHealth: (m) => pushHealth(m), ...o.brain,
  });

  const notify = managerNotifier({ command: settings.notifyCommand, watching: (id) => subscribers.has(id), cwdOf: (id) => registry?.list().find((m) => m.id === id)?.cwd, log });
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
  let budget: HostBudget | undefined, conns: ConnectionWiring | undefined, tg: TelegramHost | undefined, nodes: NodesHost | undefined, voice: VoiceHost | undefined, ears: Ears | undefined, replies: ReturnType<typeof startRepliesFor>;
  const projects = new Projects({ log });
  const tracker = new ChangeTracker({ projects, log, emit: (managerId, entry) => subscribers.emit({ type: "ev", managerId, ev: { type: "changes", entry } satisfies UiEvent }) });
  // The "Needs you" list and the stored questions start after the tasks; events before that change nothing they show.
  let needs: Needs | undefined, needAsks: NeedAsks | undefined, questions: Questions | undefined, tasksTick: (() => Promise<void>) | undefined, turnEnded: ((managerId: string) => void) | undefined;
  const hearWork = (e: HostEvent) => {
    if (e.type === "approval" || e.type === "resolved" || e.type === "status" || e.type === "question") needs?.changed(e.managerId ? [e.managerId] : []);
    if (e.type === "inbox") needs?.changed([]);
    const ev = e.type === "ev" ? (e.ev as UiEvent) : null;
    if (e.type !== "ev" || !(ev?.type === "turn_end" || (ev?.type === "task" && ev.status))) return;
    needs?.changed([e.managerId]);
    void tasksTick?.(); // a turn or a worker ended: its tasks move now, not at the next tick
  };
  /** Keeps the pictures of a finished turn's report as proofs; starts with the tasks. */
  let reports: ReturnType<typeof reportProofs> | undefined;
  /** The chats whose page says "Not sent" now, and those without a child: their page may say why it is gone. */
  const unsent = new Set<string>(), gone = new Set<string>();
  const onEvent = (e: HostEvent) => {
    subscribers.emit(e);
    // "Not sent" comes when a chat stopped with a message of his unread, whatever stopped it, and goes the moment that is sent.
    // What was said about a child that is gone ("Cut off by a restart") goes the moment a new one runs.
    if (e.type === "status" && registry) {
      const { managerId: id, manager } = e, held = !!unsentCount(manager);
      const changed = unsent.has(id) !== held, back = !manager.exit && gone.has(id);
      unsent[held ? "add" : "delete"](id);
      gone[manager.exit ? "add" : "delete"](id);
      if (changed || back) pushHealth(manager);
    }
    hearWork(e);
    reports?.onEvent(e); // skips a message turn itself
    // A message turn (manager.message.ts) shows in the chat and counts for the budget; nothing remembers it, resends it, reads it aloud or calls the owner for it.
    if (e.type === "ev" && registry?.inMessageTurn(e.managerId)) {
      budget?.onEvent(e);
      if ((e.ev as UiEvent).type === "turn_end") vaultCopy(e.managerId);
      return;
    }
    tracker.onEvent(e);
    needAsks?.onEvent(e);
    brain.onEvent(e);
    budget?.onEvent(e); conns?.onEvent(e); tg?.onEvent(e); nodes?.onHostEvent(e); if (e.type !== "voiceMode") replies?.onEvent(e);
    if (e.type === "approval") notify("approval", e.managerId);
    if (e.type === "ev" && (e.ev as UiEvent).type === "turn_end") {
      vaultCopy(e.managerId);
      notify("turn_end", e.managerId);
      if (!(e.ev as Extract<UiEvent, { type: "turn_end" }>).isError) turnEnded?.(e.managerId);
    }
  };
  const facts: HostFacts = { claudeVersion: null, crashMaxResumes: settings.crashMaxResumes };
  const claude = new HostClaudeVersion({ facts, claudeBin, read: o.claudeVersion, run: o.claudeRun, installs: o.claudeInstalls ?? (o.claudeVersion && (() => [])), refreshMs: o.claudeVersionRefreshMs, log,
    onChange: afterClaudeCheck({ list: () => registry?.list() ?? [], push: (m) => pushHealth(m), restart: (id, note) => registry!.restartWhenIdle(id, note), version: () => facts.claudeVersion, log }) });
  claude.start();
  const healthOf = (rec: ManagerRecord): Warning[] => [...health(rec, healthContext(rec, facts, Date.now(), brain.healthFacts(rec))), ...budgetHealth(rec, budget?.paused(rec.id) ?? false), ...(conns?.health(rec) ?? [])];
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
  // Auto call names move once to the name style's kind: people's names, or English animals (the old name stays an alias). "id" moves nothing.
  if (loaded && settings.nameStyle !== "id") {
    try {
      const moved = settings.nameStyle === "people" ? migrateCallNamesToPeople(loaded.state.managers, nameAvoid(log)) : migrateCallNamesToEnglish(loaded.state.managers);
      if (moved > 0) saveState(loaded.state);
    } catch (err) {
      log(`call names: move to "${settings.nameStyle}" not saved: ${msg(err)}`);
    }
  }
  // Before each spawn: the mod state (so the new session's plan guard has its model) and the mod's dir and env.
  const mod = async () => {
    budget?.writeMod();
    const config = loadConfigSync();
    return modSpawnExtras(smartSettings(config).settings, config.tiers, { log, ...(o.claudeVersion ? { runVersion: o.claudeVersion } : {}) });
  };
  const chatFacts = (rec: ManagerRecord) => ({ model: rec.model, version: rec.claudeVersion });
  const permissionMode = (rec: ManagerRecord) => {
    try {
      return managerMode(rec.cwd, loadConfigSync().policy, chatFacts(rec));
    } catch (err) {
      return void log(`manager ${rec.id}: preset unreadable, starting in the default mode: ${msg(err)}`);
    }
  };
  const reg = (registry = new ManagerRegistry({
    permissionMode, settingsMode: (rec) => settingsMode(rec.cwd, chatFacts(rec)), claudeBin, approvals, settings, onEvent, log, loadSnapshot, restore: (id) => restore(id).startsWith("restored"),
    firstTurn: (rec, text) => brain.firstTurn(rec, text), beforeTurn: (rec, uuid) => tracker.beforeTurn(rec, uuid), addDirs: (rec) => brain.addDirs(rec),
    budget: { remainingUsd: (id) => budget?.remainingUsd(id) ?? null, paused: (id) => budget?.paused(id) ?? false }, mod,
    ...(loaded ? { state: loaded.state } : {}), ...o.registry,
  }));
  for (const m of reg.list()) if (unsentCount(m)) unsent.add(m.id);
  /** One dismissable host notice per code (or one with its own action); `withdraw` drops it again. */
  const notice = (code: string, message: string, action?: PrimaryAction, facts?: SayFacts) => { if (!hostWarnings.some((w) => w.code === code)) hostWarnings.push({ code, severity: "info", message, ...(facts ? { facts } : {}), primaryAction: action ?? { label: "Dismiss", verb: "health.dismiss", args: { code } } }); };
  const withdraw = (code: string) => void dismiss({ code });
  const conn = (conns = wireConnections(reg, { log, notice, withdraw, telegram: (title, body) => tg?.ownerAlert(title, body), notify: (title) => void runNotify(settings.notifyCommand, { kind: "connection", managerId: "connections", title }).then((r) => !r.ok && log(`notify connection: ${r.error}`)) }));
  const goOn = goOnAfterPause({ reg, log, db: () => tasksDb, settings: () => smartSettings(loadConfigSync()).settings.goOn, paused: (id) => budget?.paused(id) ?? false });
  let tasksDb: ReturnType<typeof startTasks>["db"] = null; // opened below; until then no request counts as open
  budget = new HostBudget({ reg, log, onEvent: (e) => (subscribers.emit(e), needs?.changed([])), writeModState: o.writeModState ?? writeModState, modBase,
    defaultModel: (rec) => roleDefaultModel(loadConfigSync(), rec), statePath: budgetStatePath(),
    notice, withdraw, onPause: (rec) => pushHealth(rec),
    onLift: (rec, pressedAt) => void goOn(rec, pressedAt),
  });
  budget.writeMod();
  const link = createLinkHub();
  nodes = startNodes({ link: link.open, notifyCommand: settings.notifyCommand, log, notice, withdraw, autoLink: createAutoLinker({ log }), onReports: (node, items) => tg?.onNodeReports(node, items), centralSpeaks: () => tg?.centralSpeaks() ?? null, peers: { reg, paused: (id) => budget?.paused(id) ?? false } });
  const remotes = startRemotes({ log, notice, withdraw });
  const feedback = withPeers(startFeedback({ log }), { log, ...hostChat(reg, (id) => budget?.paused(id) ?? false) });
  const tasks = startTasks({ reg, chats: () => reg.list(), log, budgetPaused: (id) => budget?.paused(id) ?? false, originOf: (id, at) => originOrNull(id, () => turnOriginFor(id, at), log), retitle: (id, title) => void reg.setTitle(id, { title, rank: TITLE_RANK.prompt }, "request"), onOwnerText: (a) => void questions?.typed(a), onChanged: (ids) => needs?.changed(ids), yourCheck: (t) => board.yourCheck(t), notify: (title) => void runNotify(settings.notifyCommand, { kind: "crash", managerId: "tasks", title }).then((r) => !r.ok && log(`notify tasks: ${r.error}`)) });
  tasksDb = tasks.db;
  const notes = startNotes({ log, tasks: tasks.db, recordings: { ...recordingSteps({ claudeBin: claudeBin[0] ?? DEFAULT_CLAUDE_BIN, log }), onRecording: () => (ears?.recordingBegan(), void voice?.explicit?.stopReply()) } });
  const asked = (questions = startQuestions({ db: tasks.db, reg, adopt: tasks.adopt, budgetPaused: (id) => budget?.paused(id) ?? false, shownOnTelegram: (id) => tg?.questionShown(id) ?? false, askTurn: (id) => needAsks?.answering(id) ?? false, log, onAsked: (q) => onEvent({ type: "question", managerId: q.managerId, question: q }), onChanged: (ids) => needs?.changed(ids) }));
  const board = startBoard({ reg, db: tasks.db, log, onCard: (id, card) => (tg?.onCard(id, card), voice?.onCard(id, card)), onAsks: (id, asks) => void asked.fileProse(id, asks) });
  const list = (needs = startNeeds({ db: tasks.db, managers: () => reg.list(), approvals: () => approvals.pending(), state: (id) => board.state(id), finish: tasks.finish, emit: (e) => subscribers.emit(e), log }));
  const itemAsks = (needAsks = startNeedAsks({ db: tasks.db, reg, view: list.view, budgetPaused: (id) => budget?.paused(id) ?? false, waiting: (id) => approvals.pending().some((a) => a.managerId === id), onChanged: (ids) => list.changed(ids), log }));
  const away = startSince({ db: tasks.db, reg, needs: list.view, telegram: () => tg?.morning, language: () => configuredLanguage(log), changed: () => list.changed([]), log });
  tasksTick = tasks.tick;
  turnEnded = tasks.turnEnded;
  if (tasks.db) reports = reportProofs({ db: tasks.db, host: reg, now: Date.now, log, otherDevice: (id) => reg.inMessageTurn(id) });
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
  for (const m of reg.list()) if (m.exit) gone.add(m.id); // stopped before this host started: no status frame said so
  reg.onChildExit((m) => (vaultCopy(m.id), brain.onExit(m)));
  brain.start();
  const paused = (id: string) => budget?.paused(id) ?? false;
  const resumer = new CrashResumer({ registry: reg, settings, pushHealth, notify, log, paused });
  // Autopilot: the managers marked above are resumed 30 s after boot; crash loops retry after a cool-down; due project reminders wake their manager.
  const wake = new AutopilotWake({ registry: reg, resumer, log, paused });
  const drive = new DriveWake({ registry: reg, resumer, log, paused, db: tasks.db });
  // Once every exit hook is wired and before the socket serves: an adopted child that exits reaches them, and no send can spawn a second child.
  const boot: BootReport | undefined = await reg.reattachAll().catch((err: unknown) => void log(`boot: adopting the previous host's children failed: ${msg(err)}`));
  const handOver = tasks.db && { reg, db: tasks.db, takeover: (old: ManagerRecord, next: string) => brain.takeover(old, next, "full"), changed: (ids: string[]) => needs?.changed(ids), log };
  if (handOver) await settleHandOvers(handOver);
  // Handed-off routed chats may point at the old process's gateway port: they restart when quiet (`connStale`).
  void reg.applyConnections().catch((err: unknown) => log(`boot: applying the connections failed: ${msg(err)}`));
  wake.start();
  // No catch-up: jobs that came due while the host was down wait for their next slot.
  void rebaseDue().catch((err: unknown) => log(`jobs: rebase after boot failed: ${msg(err)}`));
  // The watchdog (hang, polling, overtime, long-cmd, pseudo-work, wait-dead) and its ladder: alert, drain or stop, owner.
  // Plus a manager that stays suspended with open tasks: one alert per episode (suspend.watch.ts).
  const suspends = hostSuspendWatch({ reg, db: tasks.db, notify: (id) => notify("suspended", id), log }), watchdog = watchdogTicker(hostWatchDeps(reg, settings.notifyCommand, log));
  const watch = async () => (suspends.tick(), await watchdog());
  sweepUploads(log);
  linkMovedChatsOnce(reg.list(), log);
  sweepOrphanBlobs(log, UPLOAD_TTL_MS);
  const timers = hostTimers({ reg, log, notifyCommand: settings.notifyCommand, conn, budget, wake, drive, watch, vaultCopy, refreshInstalls, notice, claudeBin: claudeBin[0] ?? DEFAULT_CLAUDE_BIN, ownerAlert: (title, body, news) => fileOnNode(tg?.ownerAlert(title, body, news), title, body, log, news), telegramClose: () => tg?.closesApps() ?? false, ownerText: (text, dedupe) => tg?.ownerText(text, dedupe) ?? "off" });
  // The owner's policy answer skips the budget gate: it is the owner's own turn. A budget-paused manager gets only that
  // turn: `HostBudget.onEvent` stops it again once it is quiet (deliver holds the writer lock from spawn to send).
  const policy = policyHandlers({ loadConfig, send: (id, text) => reg.send(id, text, crypto.randomUUID(), "app", [], "owner", { same: true }), onEvent, notify, log, ...o.policy });
  let shuttingDown = false, handingOff = false, tgStopped: Promise<void> | undefined;
  const grants = new HostGrants({ loadConfig, managers: () => reg.list().map((m) => m.id), agentOf: (id) => reg.list().find((m) => m.id === id)?.agent, emit: (e) => subscribers.emit(e), log });
  const dispatch = buildHandlers({
    registry: reg, approvals, subscribers, restore, health: healthOf, crashNote: (id) => reg.status(id).manager.note ?? null, agents,
    ...(tasks.db ? { taskAnchor: (id: string) => anchorFor(tasks.db!, id, reg.workNow(id).working) } : {}), ...(handOver ? { goOn: (id: string) => goOnInNew(handOver, id) } : {}),
    ...(tasks.db ? { unfile: (id: string, uuid: string) => {
      try {
        uncapture(tasks.db!, id, uuid);
        reopenAnsweredBy(tasks.db!, id, uuid);
        needs?.changed([id]);
      } catch (err) {
        log(`tasks: the message ${uuid} manager ${id} never read stays in the inbox: ${msg(err)}`);
      }
    } } : {}),
    board, drive, brain: { status: (rec) => brain.status(rec), takeover: (old, id) => brain.takeover(old, id, "lost"), forget: (id) => brain.forget(id) }, budget, grants, loadConfig, changes: { handlers: () => changesHandlers(projects, log) },
    stopping: () => shuttingDown, log, voiceOwner: (id, text, dictated, aloud) => void replies?.ownerText(id, text, "web", dictated, aloud),
  });
  const needsYou = needsYouHandler({ notify: (n) => tg?.onBrowserNeedsYou(n), notice, withdraw, mask: maskPaths });
  const folders = hostProjects();
  const sleeping = () => {
    try {
      return sleepingNow(loadConfigSync().policy?.sleep, new Date());
    } catch (err) {
      return log(`peers: sleep mode unreadable, notices go out as usual: ${msg(err)}`), false;
    }
  };
  // A friend's message (review.notice.ts): a notice on every dashboard page, its sound and, when no tab is on screen, an OS notice, and
  // Telegram when it needs the owner; nothing while muted, silent during sleep mode and quiet hours.
  const tabs = tabVisibility();
  const soundOn = (event: SoundEvent) => {
    try {
      return !!soundFor(soundSettingsOf(loadConfigSync() as unknown as Record<string, unknown>).events, event);
    } catch (err) {
      return log(`sounds: no ${event} sound, config unreadable: ${msg(err)}`), false; // a listener must not throw
    }
  };
  const noticeRules = {
    asleep: sleeping, port: DASHBOARD_PORT, log, tabVisible: tabs.visible, burst: createBurst(),
    quiet: () => {
      try {
        return inQuietHours(telegramSettings(loadConfigSync()), new Date());
      } catch (err) {
        return log(`peers: quiet hours unreadable, notices go out as usual: ${msg(err)}`), false;
      }
    },
    soundOn,
    emit: (e: HostEvent) => subscribers.emit(e),
    play: async (ring: Ring) => playRing((await loadConfig()) as unknown as Record<string, unknown>, ring),
    osNotify: (title: string) => runNotify(settings.notifyCommand, { kind: "message", managerId: "peers", title }),
  };
  const offArrival = onReviewArrival(arrivalNotices({
    ...noticeRules,
    telegram: (a) => tg?.onMessageWaiting({ id: `${a.fromDevice}:${a.msgId}`, from: a.from, to: a.to, text: a.text, ...(a.kind && a.kind !== "handled" && a.kind !== "read" ? { kind: a.kind } : {}) }),
  }));
  // The private chat between people: the same rules, never Telegram, and no sound while the owner records or talks with a manager.
  const people = peopleNotices({ ...noticeRules, busy: async () => notes.isRecording() || Object.values((await replies?.state())?.web ?? {}).some((m) => m.on && Date.now() - m.at < FRESH_MS) });
  const offPeople = onPeopleChange(people.hear);
  const offDirectory = onDirectoryChange(() => subscribers.emit({ type: "peerDirectory", id: crypto.randomUUID() }));
  // The reply desk answers friends' messages (peers.desk.ts); started after the listener above, so what it reports is heard.
  const desk = startDesk({
    log, ...hostChat(reg, paused), claudeBin: claudeBin[0] ?? DEFAULT_CLAUDE_BIN, model: () => loadConfigSync().tiers.basic,
    firstUse: () => notice("friend-auto-replies", "Messages from friends and your other computers now reach your managers. A manager can only answer them; work needs your yes. Stop all messages in Settings › Messages, or mute or block one friend in Inbox › People."),
  });
  // Made here, not by Telegram: the owner's toolbox verbs need it also when Telegram cannot start.
  const dashboardKey = bootDashboardKey(log, o.telegram?.dashboardKey);
  tg = startTelegram({ reg, projects: folders.folders, sleeping, handlers: () => ({ ...dispatch, ...tasks.handlers, ...asked.handlers }), watching: (id) => subscribers.has(id), log, voice: (i) => voice?.offerItem(i), makeAudio: async (text) => (voice ? voice.makeAudio(text) : { why: "the voice is still starting" }), voiceWords: (id, text) => replies?.ownerText(id, text, "telegram").line ?? null,
    osNotify: (title) => void runNotify(settings.notifyCommand, { kind: "connection", managerId: "telegram", title }).then((r) => !r.ok && log(`notify telegram: ${r.error}`)), ...o.telegram, dashboardKey });
  // The manager voice (on every machine, nodes too): late-bound to Telegram, which started first; a clip for the dashboard tabs is a broadcast event.
  voice = startVoiceFor({ list: () => reg.list(), telegram: () => tg, sleeping, recording: notes.isRecording, claudeBin: claudeBin[0] ?? DEFAULT_CLAUDE_BIN, notice, withdraw, log, toBrowser: (c) => { if (c.stop) ears?.stop(); subscribers.emit({ type: "voice", ...c }); }, ...o.voice });
  const earsNow = (ears = createEars({ voice: () => voice, recording: notes.isRecording, emit: (e) => subscribers.emit({ type: "ears", ...e }), log, own: addressBook(), screens: readScreens, ...o.ears }));
  link.onEars(earsNow.lines);
  replies = startRepliesFor({ voice: () => voice, list: () => reg.list(), sleeping, recording: notes.isRecording, emit: (e) => subscribers.emit(e), log, ...(o.voice?.token ? { token: o.voice.token } : {}) });
  const show = { ...showVerbs({ emit: (e) => subscribers.emit(e), tabs: () => Number(subscribers.has(GLOBAL_FEED)), nameOf: (id) => reg.list().find((m) => m.id === id)?.callName, list: () => reg.list() }), ...centralVerbs({ reg, paused, db: tasks.db, folders: () => folders.folders(), log, redact: (text) => tg?.redact(text) ?? text }) }; // T-854: Central's verbs ride with show
  // Each sleep change also reaches the live managers it covers as an app turn (sleep.notice.ts).
  const sleepNotice = sleepNotifier({ managers: () => reg.list(), send: (id, text) => reg.send(id, text, crypto.randomUUID(), "app"), paused, log });
  const onSleepEvent = (e: HostEvent) => {
    onEvent(e);
    if (e.type !== "sleep") return;
    if (e.event.action === "on") reg.sleepStarted(); // before the notice: a waiting request is answered as he falls asleep
    void sleepNotice(e.event);
  };
  const fs = fsVerbs(), offFsAlert = onUnavailable(fsAlertListener({ send: (title, body) => fileOnNode(tg?.ownerAlert(title, body), title, body, log), log }));
  // "Don't ask" lent for one task ends here; a task list that can't be read ends it too.
  const loanTick = () => reg.lendTick((id, working) => {
    try {
      const m = reg.status(id).manager.modeTask;
      return tasks.db && m ? requestOver(tasks.db, id, m, working, Date.now()) : "unclear";
    } catch (err) {
      return log(`manager ${id}: its task could not be read, so "Don't ask" ends: ${msg(err)}`), "unclear";
    }
  });
  // Not awaited, also at boot: answers a stop left undelivered go out now, and the first list is read.
  const needsTick = () => (markTick("needs"), void loanTick(), budget?.refresh(), void asked.tick(), void itemAsks.tick(), void list.tick(),void away.tick());
  timers.push(setInterval(needsTick, NEEDS_TICK_MS));
  needsTick();
  const toolbox = toolboxHost({ log, dashboardKey });
  return {
    handlers: { ...toolbox.handlers, ...dispatch, ...policy, ...fs.handlers, ...brain.handlers(), ...remotes.handlers, ...tasks.handlers, ...rethinkHandlers({ db: tasks.db, mirror: tasks.mirror, workers: (id) => reg.workerList(id), log }), ...asked.handlers, ...list.handlers, ...itemAsks.handlers, ...away.handlers, ...startHabits({ db: tasks.db, managers: () => reg.list() }).handlers,...notes.handlers, ...board.handlers, ...tg.handlers, ...voice?.handlers, "voice.ears": earsNow.verb, ...away.hear(tabs.verb(voice?.handlers)), ...replies?.handlers, ...show, ...shellHandlers({ reg, db: tasks.db, log }), "health.dismiss": dismiss, "claude.plugins.reload": () => reg.reloadPlugins(), ...claude.handlers(), "claude.auth": () => hostAuthStatus(), ...conn.handlers,
      "browser.needsYou": needsYou.verb, ...sleepVerbs({ emit: onSleepEvent, log }), ...soundVerbs({ soundOn, emit: (e) => subscribers.emit(e), port: DASHBOARD_PORT }), ...linkVerbs(link, dashboardKey, readRole) },
    managers: () => reg.list(),
    health: () => (needsYou.sweep(), hostWarnings),
    // The stopping flag, before the socket closes: no tick, resume, wake or checkpoint (model run) starts from here on,
    // and a checkpoint in flight is killed, so nothing the stop has to wait for is started while it runs.
    onStopping: () => {
      shuttingDown = true;
      itemAsks.dispose();
      for (const t of timers) clearInterval(t);
      stopJobRuns();
      claude.dispose(); fs.dispose(); offFsAlert(); offArrival(); offPeople(); offDirectory(); people.dispose(); desk.dispose();
      resumer.dispose(); conn.dispose();
      wake.dispose(); drive.dispose(); toolbox.dispose();
      brain.beginClose(); ears?.dispose(); voice?.dispose(); replies?.dispose();
      link.dispose(); nodes.dispose(); remotes.dispose(); feedback.dispose(); away.dispose(); tasks.dispose(); list.dispose(); notes.dispose(); tgStopped = tg?.dispose(); folders.dispose();
    },
    onShutdown: async () => {
      approvals.dispose();
      await Promise.all([reg.stopAll(), awaitTelegramStop(tgStopped, log), toolbox.settled()]);
      await tracker.settled(); // stopping the children closed their turns: those snapshots run git, which must not outlive the host
    },
    // A restart: every chat child keeps running for the next host (pending approvals stay in its files); never signalled.
    onHandoff: async () => {
      handingOff = true;
      approvals.dispose();
      // The Telegram stop begun in onStopping ends here, so the next host never meets this long poll (409) or resends a send.
      await Promise.all([runHandoffHooks(o.handoffHooks ?? [], log), awaitTelegramStop(tgStopped, log), toolbox.settled()]);
      const summary = await reg.handoffAll();
      flushState(); // the handed-off pids are on disk before the next host boots
      writeHandoffSummary(summary);
    },
    boot: () => boot,
    // A second stop request during a handoff (SIGTERM, Ctrl-C) exits at once but kills no child: the next host adopts
    // the ones handed off and reaps the rest at boot, as after a crash.
    onForceStop: async () => {
      brain.beginClose();
      if (handingOff) return void log("stopping now during a handoff: children are left for the next host");
      await reg.killAll();
    },
    ...(o.shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs: o.shutdownTimeoutMs }),
  };
}
