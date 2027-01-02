import { defaultSound } from "../sounds/sounds.default.ts";
import { DEFAULT_SOUND_VOLUME } from "../sounds/sounds.types.ts";
import { APPROVAL_TIMEOUT_MIN, autoMaxManagers, BRAIN_CHECKPOINT_MIN_INTERVAL_MIN, CRASH_MAX_RESUMES, CRASH_WINDOW_MIN, HOST_IDLE_SUSPEND_MIN, WORKSPACE_IDLE_STOP_MIN } from "./config.managers.limits.ts";
import type { NameStyle } from "./config.namestyle.ts";
import type { Config } from "./config.store.ts";

/**
 * Manager-host settings (PLAN/10 §4.3, §5, §7, §10); all optional in config.json, resolved by `managersSettings`.
 * The six timing fields (`FIXED_KEYS`) are not read from config.json: they carry the constants of config.managers.limits.ts so tests can inject others.
 */
export interface ManagersSettings {
  hostMaxManagers: number;
  hostIdleSuspendMin: number;
  /** Minutes a quiet Workspace chat runs before it pauses (10: the prompt cache lapses after about 5, so resuming costs nothing extra). */
  workspaceIdleStopMin: number;
  /** 0 = wait forever. */
  approvalTimeoutMin: number;
  crashMaxResumes: number;
  crashWindowMin: number;
  brainCheckpointMinIntervalMin: number;
  brainMirrorToAutoMemory: boolean;
  dashboardHost: string;
  allowedHosts: string[];
  allowedOrigins: string[];
  /** Exec form (argv), never a shell string; null = the OS notifier. */
  notifyCommand: string[] | null;
  /** Who may type, resize or take the keyboard of a terminal manager: the local browser only, or paired devices too. */
  terminalInput: TerminalInput;
  /** Managers recover by themselves and clean up after agents; absent = on. */
  autopilot: boolean;
  /** Wake an idle manager that still has open tasks (needs `autopilot`); absent = on. */
  drive: boolean;
  /** Notification sounds (src/sounds): a sound id (`app:chat`, `system:Glass`, `custom:ding.mp3`) per event, null = off. What an event really plays: `soundSettingsOf`. */
  soundConfirm: string | null;
  soundTurnEnd: string | null;
  soundAllDone: string | null;
  /** A main session's turn closed with a text for the owner. */
  soundReport: string | null;
  /** A message waits for the owner's yes or no in Inbox. */
  soundRequest: string | null;
  /** Any other message for a manager. */
  soundMessage: string | null;
  /** A message in the private chat between people. */
  soundChat: string | null;
  /** An agent opened a browser (or one with a known starter was detected). */
  soundBrowserOpen: string | null;
  /** 0 to 1. */
  soundVolume: number;
  /** Language every manager and worker uses toward the owner (`id`, `Indonesian`); null = follow the owner's messages. */
  ownerLanguage: string | null;
  /** The title managers address the owner by ("Bu", "Kak"); "you" (or "Anda") = none, only "Anda"/"you"; null = not asked yet. */
  ownerAddress: string | null;
  /** The owner's first name, for a warmer way of addressing; null = unknown. Stays on this computer. */
  ownerName: string | null;
  /** A manager may answer its own workers' permission prompts (with a reason; each answer is logged). */
  managerApprovals: boolean;
  /** Minutes a worker's prompt waits for its manager while the owner sleeps before it is denied (`managerApprovals` on). */
  managerApprovalGraceMin: number;
  /** Days a closed browser session's log and page thumbnails are kept (src/browser/browser.history.ts). */
  browserHistoryDays: number;
  /** Browsers agents start without a window load no ads or trackers (src/browser/browser.adblock.ts). */
  browserBlockAds: boolean;
  /** The app says at once what the manager looks at first, before the full answer. */
  answerAtOnce: boolean;
  /** Which names are generated: people (default), or animals in English or Indonesian. Given names stay, but for the one-time move at host start. */
  nameStyle: NameStyle;
  /** Lines of "what the owner did lately" he removed (src/brain/brain.lately.ts). */
  memoryLatelyHidden: LatelyKind[];
}

export const LATELY_KINDS = ["projects", "requests", "questions", "answer"] as const;
export type LatelyKind = (typeof LATELY_KINDS)[number];

export type TerminalInput = "loopback" | "paired";

export const MANAGERS_DEFAULTS: ManagersSettings = {
  hostMaxManagers: autoMaxManagers(),
  hostIdleSuspendMin: HOST_IDLE_SUSPEND_MIN,
  workspaceIdleStopMin: WORKSPACE_IDLE_STOP_MIN,
  approvalTimeoutMin: APPROVAL_TIMEOUT_MIN,
  crashMaxResumes: CRASH_MAX_RESUMES,
  crashWindowMin: CRASH_WINDOW_MIN,
  brainCheckpointMinIntervalMin: BRAIN_CHECKPOINT_MIN_INTERVAL_MIN,
  brainMirrorToAutoMemory: true,
  dashboardHost: "127.0.0.1",
  allowedHosts: [],
  allowedOrigins: [],
  notifyCommand: null,
  terminalInput: "loopback",
  autopilot: true,
  drive: true,
  soundConfirm: defaultSound("confirm"),
  soundTurnEnd: defaultSound("turn_end"),
  soundAllDone: defaultSound("all_done"),
  soundReport: defaultSound("report"),
  soundRequest: defaultSound("request"),
  soundMessage: defaultSound("message"),
  soundChat: defaultSound("chat"),
  soundBrowserOpen: defaultSound("browser_open"),
  soundVolume: DEFAULT_SOUND_VOLUME,
  ownerLanguage: null,
  ownerAddress: null,
  ownerName: null,
  managerApprovals: true,
  managerApprovalGraceMin: 2,
  browserHistoryDays: 30,
  browserBlockAds: true,
  answerAtOnce: true,
  nameStyle: "people",
  memoryLatelyHidden: [],
};

/** 2-40 letters, spaces or hyphens: a BCP-47 tag or a plain name, never text that could carry instructions. */
export const OWNER_LANGUAGE_RE = /^(?=.{2,40}$)[\p{L}\p{M}]+(?:[ -][\p{L}\p{M}]+)*$/u;

/** A title or first name: 1-24 letters with single spaces, dots, hyphens or apostrophes between them ("Mbak Sari", "Hj. Sri"). */
export const OWNER_CALLED_RE = /^(?=.{1,24}$)[\p{L}\p{M}]+(?:(?:\. |[ .'’-])[\p{L}\p{M}]+)*\.?$/u;
/** True for the saved `ownerAddress` of "no title, just Anda/you"; a typed "Anda" means the same. */
export const isNoTitle = (address: string): boolean => /^(?:you|anda)$/i.test(address);

/** Inclusive [min, max] per numeric key; hostMaxManagers is spec'd (1-16), the other is a chosen sane bound. */
export const MANAGERS_RANGES = {
  hostMaxManagers: [1, 16],
  managerApprovalGraceMin: [1, 10],
  browserHistoryDays: [1, 365],
} as const;

/** Fixed since 2.0.0: an old config.json may still carry these keys; they load and are ignored. */
export const FIXED_KEYS = ["hostIdleSuspendMin", "workspaceIdleStopMin", "approvalTimeoutMin", "crashMaxResumes", "crashWindowMin", "brainCheckpointMinIntervalMin"] as const;
export const MAX_ALLOWED_HOSTS = 16; // spec §10.2
export const MAX_ALLOWED_ORIGINS = 16;

const KEYS = (Object.keys(MANAGERS_DEFAULTS) as (keyof ManagersSettings)[]).filter((k) => !(FIXED_KEYS as readonly string[]).includes(k));

/** The managers keys present in a parsed config.json, untouched (validation happens in `managersSettings`). */
export function pickManagers(saved: Partial<Config>): Partial<ManagersSettings> {
  const raw = saved as Record<string, unknown>;
  return Object.fromEntries(KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
}
export { managersSettings } from "./config.managers.check.ts";
