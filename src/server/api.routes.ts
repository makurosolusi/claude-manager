import type { Database } from "bun:sqlite";
import { appsModule } from "./apps.api.ts";
import { stopModule } from "./stop.process.api.ts";
import { agentFileModule } from "./agentfile.api.ts";
import { agentUseModule } from "./agent-use.api.ts";
import { attachmentsModule } from "./attachments.api.ts";
import { skillsModule } from "./agents.skills.api.ts";
import { hireModule } from "./agents.hire.api.ts";
import { isAgentsPath, routeAgents } from "./agents.api.ts";
import { isAgentsWriteRoute, routeAgentsWrite } from "./agents.write.api.ts";
import { isApprovalsPath, isApprovalsWriteRoute, routeApprovalsRead, routeApprovalsWrite } from "./approvals.api.ts";
import { brainModule } from "./brain.api.ts";
import { globalBrainModule } from "./brain.global.api.ts";
import { claudeAuthModule } from "./claude.auth.api.ts";
import { claudeBinModule } from "./claude.bin.api.ts";
import { claudeVersionModule } from "./claude.version.api.ts";
import { claudeConnectionModule } from "./claude.connection.api.ts";
import { claudeExtModule } from "./claude.ext.api.ts";
import { claudeMemoryModule } from "./claude.memory.api.ts";
import { claudePluginsModule } from "./claude.plugins.api.ts";
import { configModule } from "./config.api.ts";
import { claudeSettingsModule } from "./claude.settings.api.ts";
import { divisionsModule } from "./divisions.api.ts";
import { decisionsModule } from "./decisions.api.ts";
import { learningModule } from "./learn.api.ts";
import { grantsModule } from "./grants.api.ts";
import { isDevicesPath, isDevicesWriteRoute, routeDevicesRead, routeDevicesWrite } from "./devices.api.ts";
import { machineModule } from "./machine.api.ts";
import { marketModule } from "./market.api.ts";
import { marketPublishModule } from "./market.publish.api.ts";
import { isManagersPath, isManagersWriteRoute, routeManagersRead, routeManagersWrite } from "./managers.api.ts";
import { modeModule } from "./managers.mode.api.ts";
import { nodesModule } from "./nodes.api.ts";
import { centralModule } from "./central.api.ts";
import { peersModule } from "./peers.api.ts";
import { peopleModule } from "./people.api.ts";
import { chatsModule as ownChatsModule } from "./chats.api.ts";
import { remotesModule } from "./remotes.api.ts";
import { remotesForwardsModule } from "./remotes.forwards.api.ts";
import { remotesTestModule } from "./remotes.test.api.ts";
import { asideModule } from "./side.question.api.ts";
import { switchModule } from "./managers.switch.api.ts";
import { teamSpendModule } from "./team.spend.api.ts";
import { telegramModule } from "./telegram.api.ts";
import { telegramHistoryModule } from "./telegram.history.api.ts";
import { telegramRemotesModule } from "./telegram.remotes.api.ts";
import { voiceModule } from "./voice.api.ts";
import { speechModule } from "./speech.api.ts";
import { speechModelsModule } from "./speech.models.api.ts";
import { speechUsageModule } from "./speech.usage.api.ts";
import { speechWarmModule } from "./speech.warm.api.ts";
import { speechVoiceModule } from "./speech.voice.api.ts";
import { quickModule } from "./quick.api.ts";
import { feedbackModule } from "./feedback.api.ts";
import { isPolicyPath, routePolicyRead } from "./policy.api.ts";
import { presetsModule } from "./presets.api.ts";
import { privacyModule } from "./privacy.api.ts";
import { policyRequestsModule } from "./policy.requests.api.ts";
import { isPolicyWriteRoute, routePolicyWrite } from "./policy.write.api.ts";
import { isProjectsPath, isProjectsWriteRoute, routeProjectsRead, routeProjectsWrite } from "./projects.api.ts";
import { isSessionsPath, isSessionsWriteRoute, routeSessionsRead, routeSessionsWrite } from "./sessions.api.ts";
import { isTiersPath, isTiersWriteRoute, routeTiersRead, routeTiersWrite } from "./tiers.api.ts";
import { jobsModule } from "./jobs.api.ts";
import { tasksModule } from "./tasks.api.ts";
import { needsModule } from "./needs.api.ts";
import { sinceModule } from "./since.api.ts";
import { windowsModule } from "./windows.api.ts";
import { habitsModule } from "./habits.api.ts";
import { tokenSaverModule } from "./token.saver.api.ts";
import { notesModule } from "./notes.api.ts";
import { recordingsModule } from "./recordings.api.ts";
import { ideasModule } from "./ideas.api.ts";
import { searchModule } from "./search.api.ts";
import { memoryModule } from "./memory.api.ts";
import { boardModule } from "./board.api.ts";
import { checkedModule } from "./checked.api.ts";
import { browserModule } from "./browser.api.ts";
import { desktopModule } from "./desktop.api.ts";
import { shellsApiModule } from "./shells.api.ts";
import { shortcutsOutsideModule } from "./shortcuts.outside.api.ts";
import { remindersModule } from "./reminders.api.ts";
import { selfWorkModule } from "./selfwork.api.ts";
import { serviceModule } from "./service.api.ts";
import { autopilotModule } from "./autopilot.api.ts";
import { smartModule } from "./smart.api.ts";
import { soundsModule } from "./sounds.api.ts";
import { storageModule } from "./storage.api.ts";
import { statusLineModule } from "./statusline.api.ts";
import { updateModule } from "./update.api.ts";
import { healthModule } from "./health.api.ts";
import { updateHoldModule } from "./dashboard.update.hold.ts";
import { updateRunModule } from "./update.run.api.ts";
import { rebindModule } from "./dashboard.rebind.api.ts";
import { terminalModule } from "./terminal.api.ts";
import { workersModule } from "./workers.api.ts";
import { workModule } from "./work.api.ts";
import { workspaceModule } from "./workspace.api.ts";
import { changesModule } from "./workspace.changes.api.ts";
import { revealModule } from "./files.reveal.api.ts";
import { messagesModule } from "./messages.api.ts";
import { filesServeModule } from "./files.serve.api.ts";
import { linksModule } from "./links.api.ts";
import { filesModule } from "./workspace.files.api.ts";
import { openModule } from "./workspace.open.api.ts";
import { previewModule } from "./workspace.preview.api.ts";
import { shellsModule } from "./workspace.shells.api.ts";
import { sidebarModule } from "./workspace.sidebar.api.ts";
import { whatsnewModule } from "./whatsnew.api.ts";
import { toolsModule } from "./tools.api.ts";
import { chatsModule } from "./workspace.chats.api.ts";
import { worktreeModule } from "./workspace.worktree.api.ts";
import { cleanModule } from "./workspace.clean.api.ts";
import type { WriteSession } from "./write.guard.ts";

/** An async /api module: GET goes to `read`, a write method to `write` (after the Host guard in dashboard.api.ts). */
export interface ApiModule {
  matches(pathname: string): boolean;
  isWrite(method: string, pathname: string): boolean;
  /** `req` and `session` are for the GETs that need the token (checkRead); most modules ignore them, and a caller without them gets 403 there. */
  read(db: Database, url: URL, req?: Request, session?: WriteSession, port?: number): Response | Promise<Response> | undefined;
  write(req: Request, db: Database, pathname: string, session: WriteSession, port: number): Promise<Response>;
}

/** A GET that would answer 503 + `action: "start-host"` answers 200 `{ hostDown: true, ...body }` instead (a read of a stopped host is not a failed request). Writes keep 503. */
export const hostDownOk = (m: ApiModule): ApiModule => ({
  ...m,
  read(db, url, req, session, port) {
    const out = m.read(db, url, req, session, port);
    if (!out) return out;
    return Promise.resolve(out).then(async (res) => {
      if (res.status !== HTTP_UNAVAILABLE) return res;
      const body = (await res.clone().json().catch(() => null)) as { action?: string } | null;
      return body?.action === "start-host" ? Response.json({ hostDown: true, ...body }) : res;
    });
  },
});

const HTTP_UNAVAILABLE = 503;

export const API_MODULES: readonly ApiModule[] = ([
  agentFileModule, // /api/agent-file/install and /api/agents/:name/export; before the agents module, whose /api/agents/:name would match first
  skillsModule, // /api/agent-skills (exact path, read-only)
  hireModule, // /api/agents/hire and /api/agents/:name/upstream; before the agents module, whose /api/agents/:name would match first
  { matches: isAgentsPath, isWrite: isAgentsWriteRoute, read: (db, url) => routeAgents(db, url.pathname), write: routeAgentsWrite },
  { matches: isTiersPath, isWrite: isTiersWriteRoute, read: (db, url) => routeTiersRead(db, url.pathname), write: (req, _db, p, s, port) => routeTiersWrite(req, p, s, port) },
  divisionsModule, // /api/divisions and /api/divisions/:id[/roster] (own prefix, no overlap)
  marketPublishModule, // exact paths /api/market/{publish,token,published}; before the market module, whose prefix would match first
  marketModule, // /api/market/* (no overlap)
  agentUseModule, // /api/agent-use (exact path, read-only)
  attachmentsModule, // /api/attachments[/:key] (own prefix, read-only)
  storageModule, // /api/storage and /api/storage/{groups,items,clean,delete,restore} (own prefix, no overlap)
  teamSpendModule, // /api/usage/teams (exact path, read-only)
  speechUsageModule, // /api/usage/speech (exact path, read-only)
  decisionsModule, ///api/decisions (exact path, read-only)
  workModule, // /api/work and /api/work/steps (exact paths, read-only)
  learningModule, // /api/learning (exact path, read-only)
  remindersModule, // /api/reminders (own prefix, no overlap)
  jobsModule, // /api/jobs (own prefix, no overlap)
  tasksModule, // /api/tasks, /api/tasks/analytics, /api/tasks/:id[/priority|/status|/comments] (own prefix, no overlap)
  needsModule, // /api/needs[/answer|undo|snooze|finish] (own prefix, no overlap)
  sinceModule, // /api/since[/now|/seen|/summary] (own prefix, no overlap)
  windowsModule, // /api/windows (exact path, read-only)
  tokenSaverModule, // /api/habits/saver[/undo] (exact paths); before the habits module, whose prefix would match first
  habitsModule, // /api/habits[/rules|/act]
  notesModule, // /api/notes, /api/notes/:id[/...] and /api/notes/assets[/:sha] (own prefix, no overlap)
  ideasModule, // /api/ideas, /api/ideas/:id[/take] and /api/ideas/pictures/:sha (own prefix, no overlap)
  searchModule, // /api/search and /api/search/last (exact paths, read-only)
  memoryModule, // /api/memory/search (exact path, read-only)
  recordingsModule, // /api/recordings[/active|/:note[/parts|/state|/retry|/audio[/:n]]] (own prefix, no overlap)
  nodesModule, // /api/nodes (own prefix, no overlap)
  centralModule, // /api/central (exact path; GET overview, POST open)
  peersModule, // /api/peers and /api/peers/{threads[/:id],post,open,name,hide,block,unblock,unlink,invite,join,refresh} (own prefix, no overlap)
  peopleModule, // /api/people-chat[/files[/:id]|/settings|/:device[/send|/read|/messages/:id]] (own prefix, no overlap)
  ownChatsModule, // /api/chats[/link|/password|/:chat[/avatar|/photo/:message|/send|/read]] (own prefix, no overlap)
  browserModule, // /api/browser/{sessions,profiles}[/:id|/:name[/login]] (own prefix, no overlap)
  desktopModule, // /api/desktop[/seen|/{enable,disable,stop,open,repair,answer,allow,agent}] (own prefix, no overlap)
  remotesForwardsModule, // /api/remotes/:name/forwards[/:local] and /api/remotes/_ports/:port; before remotesModule, whose :name route would match first
  remotesTestModule, // /api/remotes/_test; same reason
  remotesModule, // /api/remotes and /api/remotes/{events,:name/tunnel} (own prefix, no overlap)
  serviceModule, // /api/service and /api/service/{install,uninstall,restart} (exact paths)
  grantsModule, // /api/authority (no overlap with the prefixes below)
  claudeSettingsModule, // /api/claude/{projects,settings,hooks}; the four /api/claude modules match exact paths, no overlap
  claudeAuthModule, // exact paths /api/claude/auth{,/login,/login/cancel}
  claudeConnectionModule, // exact paths /api/claude/connections{,/test,/backups,/restore,/import-env,/history}
  claudeBinModule, // exact path /api/claude/binary
  claudeVersionModule, // exact paths /api/claude/version{,/recheck} and /api/claude/remotes/update
  claudeExtModule,
  claudePluginsModule,
  claudeMemoryModule,
  policyRequestsModule, // before the policy module, whose /api/policy/* prefix would swallow /api/policy/requests
  presetsModule, // same: /api/policy/presets
  { matches: isPolicyPath,isWrite: isPolicyWriteRoute, read: routePolicyRead, write: routePolicyWrite },
  { matches: isProjectsPath, isWrite: isProjectsWriteRoute, read: routeProjectsRead, write: routeProjectsWrite },
  { matches: isSessionsPath, isWrite: isSessionsWriteRoute, read: routeSessionsRead, write: routeSessionsWrite },
  appsModule, // exact path /api/machine/apps; before the machine module, whose prefix would swallow it
  stopModule, // exact paths /api/machine/stop{,/preview}; same reason
  machineModule, // /api/machine/*
  privacyModule, // /api/privacy (exact path)
  statusLineModule, // /api/statusline (exact path)
  telegramModule, // /api/telegram and /api/telegram/{token,pair,pair/confirm,unpair,test,afk,settings} (exact paths)
  telegramHistoryModule, // /api/telegram/messages (exact path) and /api/telegram/media/:file (own prefix, no overlap)
  telegramRemotesModule, // /api/telegram/remotes/{link,unlink} (exact paths)
  voiceModule, // /api/voice and /api/voice/{settings,test,seen} (exact paths)
  speechModule, // /api/speech, /api/speech/{files,transcribe} (exact paths) and /api/speech/key/:id
  speechModelsModule, // /api/speech/{models,preview,try/listen,try/speak} (exact paths)
  speechWarmModule, // /api/speech/warm (exact path)
  speechVoiceModule, // /api/speech/voice (exact path)
  quickModule, // /api/quick (exact path)
  feedbackModule, // /api/feedback and /api/feedback/{token,test,send,generate,remotes/apply} (exact paths)
  soundsModule, // /api/sounds and /api/sounds/{test,upload,adopt} (exact paths)
  { matches: isDevicesPath, isWrite: isDevicesWriteRoute, read: (_db, url) => routeDevicesRead(url), write: (req, _db, p, s, port) => routeDevicesWrite(req, p, s, port) },
  autopilotModule, // /api/autopilot (exact path)
  configModule, // /api/config (exact path)
  shortcutsOutsideModule, // /api/shortcuts/outside (exact path, read-only)
  updateModule, // /api/update (exact path, read-only)
  healthModule, // /api/health (exact path, read-only; this computer only)
  updateHoldModule, // /api/update/hold (exact path, POST only)
  updateRunModule, // /api/update/run (exact path; POST starts the update, this computer or its ssh tunnel only)
  rebindModule, // /api/dashboard/rebind and /api/dashboard/rebind/confirm (exact paths)
  whatsnewModule, // /api/whatsnew, /api/whatsnew/seen and /api/whatsnew/media/:name (own prefix, no overlap)
  toolsModule, // /api/tools{,/use,/recent,/seen} (own prefix, no overlap)
  workspaceModule, // /api/workspace/{roots,upload,history} (exact paths, no overlap)
  filesModule, // /api/workspace/files/* (own prefix, no overlap)
  filesServeModule, // /api/files/{serve,exists} (exact paths; serve also answers HEAD)
  revealModule, // /api/files/reveal (exact path; this computer only)
  messagesModule, // /api/messages{,/open,/icon} (exact paths; the owner only)
  linksModule, // /api/links/card (exact path, read-only)
  changesModule, // /api/workspace/changes{,/diff,/undo} (exact paths)
  openModule, // /api/workspace/{browse,open,create} (exact paths)
  shellsModule, // /api/workspace/shells (exact path)
  previewModule, // /api/workspace/preview{,/detect} (exact paths)
  sidebarModule, // /api/workspace/{sidebar,git} (exact paths)
  chatsModule, // /api/workspace/chats/{cleanup,trash,untrash,archive-stale} (exact paths)
  worktreeModule, // /api/workspace/worktree (exact path)
  cleanModule, // /api/workspace/projects/clean (exact path)
  smartModule, // before the managers module: /api/managers/:id/model (plus /api/budget, /api/smart)
  selfWorkModule, // before the managers module: exact path /api/managers/self-work
  terminalModule, // before the managers module: /api/managers/:id/terminal{,/workers/:agentId/log}
  boardModule, // before the managers module: exact path /api/managers/:id/board
  checkedModule, // same: /api/managers/:id/checked
  shellsApiModule, // before the managers module: /api/managers/:id/shells{,/:taskId/tail|stop}
  workersModule, // before the managers module, whose /api/managers/* prefix would swallow /api/managers/:id/workers
  globalBrainModule, // before the brain module, whose /api/brain/ prefix would swallow /api/brain/_global
  brainModule, // before the managers module, whose /api/managers/* prefix would swallow /api/managers/:id/checkpoint
  modeModule, // same: /api/managers/:id/mode
  switchModule, // same: /api/managers/:id/division
  asideModule, // same: /api/managers/:id/aside
  { matches: isManagersPath, isWrite: isManagersWriteRoute, read: routeManagersRead, write: routeManagersWrite },
  { matches: isApprovalsPath, isWrite: isApprovalsWriteRoute, read: routeApprovalsRead, write: routeApprovalsWrite },
] satisfies ApiModule[]).map(hostDownOk);

/** True when method + path is any module's write route. */
export const isWriteRoute = (method: string, pathname: string) => API_MODULES.some((m) => m.isWrite(method, pathname));
