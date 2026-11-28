import type { Config } from "./config.store.ts";

/** Manager-host settings (PLAN/10 §4.3, §5, §7, §10); all optional in config.json, resolved by `managersSettings`. */
export interface ManagersSettings {
  hostMaxManagers: number;
  hostIdleSuspendMin: number;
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
}

export const MANAGERS_DEFAULTS: ManagersSettings = {
  hostMaxManagers: 4,
  hostIdleSuspendMin: 30,
  approvalTimeoutMin: 60,
  crashMaxResumes: 3,
  crashWindowMin: 10,
  brainCheckpointMinIntervalMin: 10,
  brainMirrorToAutoMemory: true,
  dashboardHost: "127.0.0.1",
  allowedHosts: [],
  allowedOrigins: [],
  notifyCommand: null,
};

const MINUTES_PER_DAY = 1440;
/** Inclusive [min, max] per numeric key; hostMaxManagers is spec'd (1-16), the rest are chosen sane bounds. */
export const MANAGERS_RANGES = {
  hostMaxManagers: [1, 16],
  hostIdleSuspendMin: [1, MINUTES_PER_DAY],
  approvalTimeoutMin: [0, MINUTES_PER_DAY],
  crashMaxResumes: [0, 10],
  crashWindowMin: [1, 120],
  brainCheckpointMinIntervalMin: [1, MINUTES_PER_DAY],
} as const;
export const MAX_ALLOWED_HOSTS = 16; // spec §10.2
export const MAX_ALLOWED_ORIGINS = 16;
const ORIGIN_RE = /^https?:\/\/\S+$/;

type NumKey = keyof typeof MANAGERS_RANGES;
const KEYS = Object.keys(MANAGERS_DEFAULTS) as (keyof ManagersSettings)[];

/** The managers keys present in a parsed config.json, untouched (validation happens in `managersSettings`). */
export function pickManagers(saved: Partial<Config>): Partial<ManagersSettings> {
  const raw = saved as Record<string, unknown>;
  return Object.fromEntries(KEYS.filter((k) => raw[k] !== undefined).map((k) => [k, raw[k]]));
}

const isStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);

/** Resolves every managers key from config: out-of-range numbers clamp, anything else invalid falls back to the default; never throws. */
export function managersSettings(config: Partial<Config>): { settings: ManagersSettings; warnings: string[] } {
  const raw = config as Record<string, unknown>;
  const warnings: string[] = [];
  const settings: ManagersSettings = { ...MANAGERS_DEFAULTS, allowedHosts: [], allowedOrigins: [] };
  const bad = (key: string, why: string) => warnings.push(`${key}: ${why}; using ${JSON.stringify(MANAGERS_DEFAULTS[key as keyof ManagersSettings])}`);

  for (const key of Object.keys(MANAGERS_RANGES) as NumKey[]) {
    const v = raw[key];
    if (v === undefined) continue;
    const [min, max] = MANAGERS_RANGES[key];
    if (typeof v !== "number" || !Number.isInteger(v)) { bad(key, "must be an integer"); continue; }
    settings[key] = Math.min(max, Math.max(min, v));
    if (settings[key] !== v) warnings.push(`${key}: ${v} is outside ${min}-${max}; clamped to ${settings[key]}`);
  }
  const mirror = raw.brainMirrorToAutoMemory;
  if (mirror !== undefined) typeof mirror === "boolean" ? (settings.brainMirrorToAutoMemory = mirror) : bad("brainMirrorToAutoMemory", "must be a boolean");
  const host = raw.dashboardHost;
  if (host !== undefined) isStr(host) ? (settings.dashboardHost = host.trim()) : bad("dashboardHost", "must be a non-empty string");
  const hosts = raw.allowedHosts;
  if (hosts !== undefined) {
    if (isStrList(hosts) && hosts.length <= MAX_ALLOWED_HOSTS) settings.allowedHosts = hosts.map((h) => h.trim());
    else bad("allowedHosts", `must be an array of at most ${MAX_ALLOWED_HOSTS} non-empty strings`);
  }
  const origins = raw.allowedOrigins;
  if (origins !== undefined) {
    if (isStrList(origins) && origins.length <= MAX_ALLOWED_ORIGINS && origins.every((o) => ORIGIN_RE.test(o))) settings.allowedOrigins = origins;
    else bad("allowedOrigins", `must be an array of at most ${MAX_ALLOWED_ORIGINS} http(s):// origins`);
  }
  const cmd = raw.notifyCommand;
  if (cmd !== undefined && cmd !== null) {
    if (isStrList(cmd) && cmd.length > 0) settings.notifyCommand = cmd;
    else bad("notifyCommand", "must be a non-empty array of strings (exec form), not a shell string");
  }
  return { settings, warnings };
}
