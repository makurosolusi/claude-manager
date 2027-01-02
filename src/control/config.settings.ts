import { MANAGERS_DEFAULTS, FIXED_KEYS, MANAGERS_RANGES, type ManagersSettings, managersSettings } from "../config/config.managers.ts";
import { NODE_SETTINGS } from "../nodes/nodes.config.ts";
import { FEEDBACK_SETTINGS } from "../feedback/feedback.config.ts";
import { VOICE_SETTINGS } from "../voice/voice.config.ts";
import { SPEECH_SETTINGS } from "../speech/speech.config.ts";
import { TELEGRAM_SETTINGS } from "../telegram/telegram.config.ts";
import { SHORTCUT_SETTINGS } from "../shortcuts/shortcuts.config.ts";
import { checkClaudeBin } from "../claude/claude.bin.ts";
import { BUDGET_USD_RANGE, smartDefaults, smartSettings } from "../config/config.smart.ts";
import { agentMayPublish, type Config, DEFAULT_TIER_MODELS, logDetailOf, type Tier, TIERS } from "../config/config.store.ts";
import { LATEST_MODEL } from "../roles/model.ids.ts";
import { soundSettingsOf } from "../sounds/sounds.config.ts";
import { SOUND_EVENTS, SOUND_KEYS, SOUND_VOLUME_RANGE } from "../sounds/sounds.types.ts";
import { DEFAULT_LOG_DETAIL, LOG_DETAILS } from "../policy/audit.detail.ts";
import { DEFAULT_DASHBOARD_PORT } from "../server/dashboard.api.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// Every user-facing setting of config.json in one table: type, range, default, meaning, when it applies, and where a write
// goes. A key the page can change is written by the page's own operation; the rest go through `applyConfig`.

export type SettingType = "bool" | "int" | "number" | "text" | "list";
export interface Setting {
  key: string;
  type: SettingType;
  values?: readonly string[];
  range?: readonly [number, number];
  nullable?: true;
  default: unknown;
  summary: string;
  /** When a running process sees it. */
  applies: "now" | "host restart" | "dashboard restart" | "next start";
  get: (c: Config) => unknown;
  /** Proves a new (non-null) value before anything is written; throws with the reason. */
  check?: (value: string) => Promise<unknown>;
  /** Only the owner changes it (a terminal that is not an agent session, or the page named here): it picks a program to run, or what the audit keeps. */
  ownerOnly?: string;
  /** The operation the page uses, with this value's inputs; absent = a plain key of config.json. */
  op?: (value: unknown) => { id: string; values: Record<string, unknown> };
}

const [ON_HOST, ON_DASHBOARD] = ["host restart", "dashboard restart"] as const;
const MANAGER_KEYS: Record<Exclude<keyof ManagersSettings, (typeof FIXED_KEYS)[number]>, Omit<Setting, "key" | "default" | "get" | "range">> = {
  hostMaxManagers: { type: "int", summary: "Managers that may run at once", applies: ON_HOST },
  brainMirrorToAutoMemory: { type: "bool", summary: "Copy a project's brain into Claude Code's auto memory", applies: ON_HOST },
  dashboardHost: { type: "text", summary: "Address the dashboard binds (0.0.0.0 = every interface)", applies: ON_DASHBOARD },
  allowedHosts: { type: "list", summary: "Extra Host names the dashboard answers to (a proxy's name)", applies: ON_DASHBOARD },
  allowedOrigins: { type: "list", summary: "Extra origins that may write", applies: ON_DASHBOARD },
  notifyCommand: { type: "list", nullable: true, summary: "Program and arguments run for a notification (none = the system notifier)", applies: ON_HOST, ownerOnly: "the dashboard" },
  autopilot: { type: "bool", summary: "Managers recover by themselves and clean up after agents", applies: "now" },
  drive: { type: "bool", summary: "Wake idle managers that still have open tasks", applies: "now" },
  soundConfirm: { type: "text", nullable: true, summary: "Sound when Claude asks for confirmation (sound id, none = off); see `claude-manager sounds`", applies: "now" },
  soundReport: { type: "text", nullable: true, summary: "Sound when a report appears at the end of a turn (sound id, none = off)", applies: "now" },
  soundTurnEnd: { type: "text", nullable: true, summary: "Sound when a turn ends while work remains (sound id, none = off)", applies: "now" },
  soundAllDone: { type: "text", nullable: true, summary: "Sound when a turn ends and all workers are done (sound id, none = off)", applies: "now" },
  soundRequest: { type: "text", nullable: true, summary: "Sound when a message needs your yes or no in Inbox (sound id, none = off)", applies: "now" },
  soundMessage: { type: "text", nullable: true, summary: "Sound when a message for a manager arrives (sound id, none = off)", applies: "now" },
  soundChat: { type: "text", nullable: true, summary: "Sound when a private chat message arrives (sound id, none = off)", applies: "now" },
  soundBrowserOpen: { type: "text", nullable: true, summary: "Sound when an agent opens a browser, or a browser with a known starter is detected (sound id, none = off)", applies: "now" },
  soundVolume: { type: "number", summary: "Volume of notification sounds, 0 to 1", applies: "now" },
  ownerLanguage: { type: "text", nullable: true, summary: "Language managers write to you in, such as id or Indonesian (none = follow your messages)", applies: "now" },
  ownerAddress: { type: "text", nullable: true, summary: "Title managers address you by, such as Bu, Mbak or Kak (you = no title, none = not asked yet)", applies: "now" },
  ownerName: { type: "text", nullable: true, summary: "Your first name, for a warmer way of addressing you (none = unknown); stays on this computer", applies: "now" },
  managerApprovals: { type: "bool", summary: "A manager may answer its own workers' permission prompts, with a reason (each answer is logged)", applies: "now", ownerOnly: "the dashboard" },
  managerApprovalGraceMin: { type: "int", summary: "Minutes a worker's prompt waits for its manager while you sleep before it is denied (1-10)", applies: "now", ownerOnly: "the dashboard" },
  browserHistoryDays: { type: "int", summary: "Days a closed browser session's log and page thumbnails are kept (1-365)", applies: "now" },
  browserBlockAds: { type: "bool", summary: "Browsers agents open without a window load no ads or trackers", applies: "now" },
  answerAtOnce: { type: "bool", summary: "The app says at once what the manager looks at first, before the full answer", applies: "now" },
  nameStyle: { type: "text", values: ["people", "en", "id"], summary: "Generated names of managers and terminals: people (default; terminals get English fruit), en English animals or id Indonesian animals; given names stay, but for one move at host start", applies: "now" },
  terminalInput: { type: "text", values: ["loopback", "paired"], summary: "Who may type into a terminal manager: this computer, or paired devices too", applies: ON_DASHBOARD },
  memoryLatelyHidden: { type: "list", summary: "Lines of what you did lately that managers are not told: projects, requests, questions, answer", applies: "now", ownerOnly: "the dashboard" },
};
/** What a managers key is now; a sound as the event really plays it. */
function managersValue(c: Config, key: keyof typeof MANAGER_KEYS): unknown {
  const event = SOUND_EVENTS.find((e) => SOUND_KEYS[e] === key);
  return event ? soundSettingsOf(c as unknown as Record<string, unknown>).events[event] : managersSettings(c).settings[key];
}
const managers = (Object.keys(MANAGER_KEYS) as (keyof typeof MANAGER_KEYS)[]).map((key): Setting => ({
  key, ...MANAGER_KEYS[key], default: MANAGERS_DEFAULTS[key], get: (c) => managersValue(c, key),
  ...(Object.hasOwn(MANAGERS_RANGES, key) ? { range: MANAGERS_RANGES[key as keyof typeof MANAGERS_RANGES] } : {}),
  ...(key === "soundVolume" ? { range: SOUND_VOLUME_RANGE } : {}),
}));

const smart = (c: Config) => smartSettings(c).settings;
const D = smartDefaults();
const budget = (input: string) => (value: unknown) => ({ id: "budget.set", values: { [input]: value } });
const tier = (t: Tier): Setting => ({
  // The default is a value a reset can write: `latest` makes the tier auto again; an auto tier reads back as `latest`.
  key: `tiers.${t}`, type: "text", default: LATEST_MODEL, applies: "next start",
  summary: `Model ID behind the ${t} tier; default "latest" = the newest model of the family (fallback ${DEFAULT_TIER_MODELS[t]})`,
  get: (c) => (c.tiersAuto?.[t] !== undefined ? LATEST_MODEL : c.tiers[t]), op: (value) => ({ id: "tiers.set", values: { tier: t, model: value } }),
});

export const SETTINGS: readonly Setting[] = [
  ...TIERS.map(tier),
  { key: "smart.routing", type: "text", values: ["auto", "saver", "off"], default: D.routing, summary: "Model routing of built-in subagents", applies: "now", get: (c) => smart(c).routing, op: budget("routing") },
  { key: "smart.planGuard", type: "bool", default: D.planGuard, summary: "Plan-mode guard", applies: "now", get: (c) => smart(c).planGuard, op: budget("planGuard") },
  { key: "smart.budget.enabled", type: "bool", default: D.budget.enabled, summary: "Enforce the spend limits", applies: "now", get: (c) => smart(c).budget.enabled, op: budget("enabled") },
  { key: "smart.budget.dailyUsd", type: "number", range: BUDGET_USD_RANGE, default: D.budget.dailyUsd, summary: "Daily spend limit in USD, all managers together", applies: "now", get: (c) => smart(c).budget.dailyUsd, op: budget("dailyUsd") },
  { key: "smart.budget.weeklyUsd", type: "number", range: BUDGET_USD_RANGE, nullable: true, default: null, summary: "Weekly spend limit in USD (none = no limit)", applies: "now", get: (c) => smart(c).budget.weeklyUsd ?? null, op: budget("weeklyUsd") },
  { key: "smart.goOn.afterAdd", type: "bool", default: D.goOn.afterAdd, summary: "A chat a limit cut in the middle of an open request goes on by itself after your own +$5 press", applies: "now", get: (c) => smart(c).goOn.afterAdd, op: budget("goOnAfterAdd"), ownerOnly: "the dashboard's Budget page" },
  { key: "smart.goOn.newDay", type: "bool", default: D.goOn.newDay, summary: "The same at midnight, when a new day begins", applies: "now", get: (c) => smart(c).goOn.newDay, op: budget("goOnNewDay"), ownerOnly: "the dashboard's Budget page" },
  { key: "storePromptText", type: "bool", default: true, summary: "Keep prompt text in the local database (off = metadata only)", applies: "now", get: (c) => c.storePromptText },
  { key: "logDetail", type: "text", values: LOG_DETAILS, default: DEFAULT_LOG_DETAIL, summary: "What Logs › What happened records per action: full = project, file or folder and the command (secrets removed); basic = names only, no command; off = only who, what kind and the outcome", applies: "now", get: logDetailOf, ownerOnly: "the dashboard" },
  { key: "dashboardPort", type: "int", range: [1, 65_535], default: DEFAULT_DASHBOARD_PORT, summary: "Port of the dashboard", applies: ON_DASHBOARD, get: (c) => c.dashboardPort ?? DEFAULT_DASHBOARD_PORT },
  { key: "dashboardPrivacy", type: "bool", default: false, summary: "Start the dashboard in privacy mode", applies: ON_DASHBOARD, get: (c) => c.dashboardPrivacy ?? false },
  { key: "autoUpdate", type: "bool", default: true, summary: "Install new claude-manager releases by itself when it is safe (a day after release, no busy chats, no open terminals)", applies: "now", get: (c) => c.autoUpdate !== false, ownerOnly: "the dashboard" },
  { key: "linkPreviews", type: "bool", default: true, summary: "Read a web page a chat already looked up, to show its title and short quote when you point at its link (off = only site and address)", applies: "now", get: (c) => c.linkPreviews !== false, ownerOnly: "the dashboard" },
  { key: "marketAgentPublish", type: "bool", default: true, summary: "Let the manager publish to a market with your saved token (on by default; turning it back on after off needs you, not an agent)", applies: "now", get: agentMayPublish },
  { key: "claudePath", type: "text", nullable: true, default: null, summary: "Full path of the Claude Code program to run (none = find it automatically)", applies: "now", get: (c) => c.claudePath ?? null, check: checkClaudeBin, ownerOnly: "the dashboard's Claude page" },
  ...managers,
  ...NODE_SETTINGS,
  ...FEEDBACK_SETTINGS,
  ...TELEGRAM_SETTINGS,
  ...VOICE_SETTINGS,
  ...SPEECH_SETTINGS,
  ...SHORTCUT_SETTINGS,
];

/** Keys of config.json set by other commands, so `config list` can say where. */
export const CONFIG_ELSEWHERE: Readonly<Record<string, string>> = {
  hiddenProjects: "projects hide", privateProjects: "projects private", roleModels: "roles set", customRoles: "agents create", roleOverrides: "agents edit",
  disabledRoles: "agents disable", policy: "policy", desktop: `the dashboard's ${DESKTOP_NAME} page`, smart: "smart.* keys above", tiers: "tiers.* keys above", statusLine: "statusline use",
  migrations: "none: kept by claude-manager so an old default is unset once",
  tiersAuto: "none: in memory only, never stored",
  tiersPinned: "tiers.* keys above (tiers you picked a model for; latest removes one)",
};

/** Settings of the voice services that are no longer used, as an older config.json may still hold them: read by nobody, never rewritten. */
const GONE_SETTINGS: ReadonlySet<string> = new Set([
  "speech.auto", "speech.listen", "speech.speak", "speech.primary.listen", "speech.primary.speak", "speech.customOpen", "speech.live", "speech.monthlyCapUsd",
  "speech.models.listen.openai", "speech.models.listen.openrouter", "speech.models.listen.server", "speech.models.speak.openai", "speech.models.speak.openrouter",
  "speech.voices.openai", "speech.voices.openrouter", "speech.baseUrls.openai", "speech.baseUrls.openrouter", "voice.baseUrl", "voice.model",
]);
/** Why a setting that was here before is not any more; undefined for every other key. */
export const goneSetting = (key: string): string | undefined =>
  GONE_SETTINGS.has(key) ? `${key} is gone: this computer listens and speaks by itself, nothing to set.` : undefined;

export const findSetting = (key: string): Setting | undefined => SETTINGS.find((s) => s.key === key);
