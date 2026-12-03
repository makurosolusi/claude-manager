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
}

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
};

const MINUTES_PER_DAY = 1440;
/** Inclusive [min, max] per numeric key; hostMaxManagers is spec'd (1-16), the rest are chosen sane bounds. */
export const MANAGERS_RANGES = {
  hostMaxManagers: [1, 16],
  hostIdleSuspendMin: [1, MINUTES_PER_DAY],
  workspaceIdleStopMin: [1, MINUTES_PER_DAY],
  approvalTimeoutMin: [0, MINUTES_PER_DAY],
  crashMaxResumes: [0, 10],
  crashWindowMin: [1, 120],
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
