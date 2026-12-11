import { DEFAULT_SOUND_VOLUME } from "../sounds/sounds.types.ts";
import type { Config } from "./config.store.ts";

/** Manager-host settings (PLAN/10 §4.3, §5, §7, §10); all optional in config.json, resolved by `managersSettings`. */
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
  /** Exec form (argv), never a shell string; null = no notifications. */
  notifyCommand: string[] | null;
  /** Who may type, resize or take the keyboard of a terminal manager: the local browser only, or paired devices too. */
  terminalInput: TerminalInput;
  /** Managers recover by themselves and clean up after agents; absent = on. */
  autopilot: boolean;
  /** Notification sounds (src/sounds): a sound id (`system:Glass`, `custom:ding.mp3`) per event, null = off. */
  soundConfirm: string | null;
  soundTurnEnd: string | null;
  soundAllDone: string | null;
  /** 0 to 1. */
  soundVolume: number;
  /** Language every manager and worker uses toward the owner (`id`, `Indonesian`); null = follow the owner's messages. */
  ownerLanguage: string | null;
  /** Whether a manager may answer its own workers' permission prompts: off, low-risk ones only, all, or all but only while sleep mode covers the project. */
  managerApprovals: ManagerApprovals;
  /** Minutes a worker's prompt waits for its manager while the owner sleeps before it is denied (`managerApprovals` on). */
  managerApprovalGraceMin: number;
}

export const MANAGER_APPROVALS = ["off", "low", "all", "sleep-only"] as const;
export type ManagerApprovals = (typeof MANAGER_APPROVALS)[number];

export type TerminalInput = "loopback" | "paired";

export const MANAGERS_DEFAULTS: ManagersSettings = {
  hostMaxManagers: 4,
  hostIdleSuspendMin: 30,
  workspaceIdleStopMin: 10,
  approvalTimeoutMin: 60,
  crashMaxResumes: 3,
  crashWindowMin: 10,
  brainCheckpointMinIntervalMin: 10,
  brainMirrorToAutoMemory: true,
  dashboardHost: "127.0.0.1",
  allowedHosts: [],
  allowedOrigins: [],
  notifyCommand: null,
  terminalInput: "loopback",
  autopilot: true,
  soundConfirm: null,
  soundTurnEnd: null,
  soundAllDone: null,
  soundVolume: DEFAULT_SOUND_VOLUME,
  ownerLanguage: null,
  managerApprovals: "off",
  managerApprovalGraceMin: 2,
};

/** 2-40 letters, spaces or hyphens: a BCP-47 tag or a plain name, never text that could carry instructions. */
export const OWNER_LANGUAGE_RE = /^(?=.{2,40}$)[\p{L}\p{M}]+(?:[ -][\p{L}\p{M}]+)*$/u;

const MINUTES_PER_DAY = 1440;
/** Inclusive [min, max] per numeric key; hostMaxManagers is spec'd (1-16), the rest are chosen sane bounds. */
export const MANAGERS_RANGES = {
  hostMaxManagers: [1, 16],
  hostIdleSuspendMin: [1, MINUTES_PER_DAY],
  workspaceIdleStopMin: [1, MINUTES_PER_DAY],
  approvalTimeoutMin: [0, MINUTES_PER_DAY],
  crashMaxResumes: [0, 10],
  crashWindowMin: [1, 120],
  managerApprovalGraceMin: [1, 10],
  brainCheckpointMinIntervalMin: [1, MINUTES_PER_DAY],
} as const;
export const MAX_ALLOWED_HOSTS = 16; // spec §10.2
export const MAX_ALLOWED_ORIGINS = 16;

const KEYS = Object.keys(MANAGERS_DEFAULTS) as (keyof ManagersSettings)[];

/** The managers keys present in a parsed config.json, untouched (validation happens in `managersSettings`). */
export function pickManagers(saved: Partial<Config>): Partial<ManagersSettings> {
  const raw = saved as Record<string, unknown>;
  return Object.fromEntries(KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
}
export { managersSettings } from "./config.managers.check.ts";
