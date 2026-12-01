import type { Config } from "./config.store.ts";
import {
  MANAGERS_DEFAULTS, MANAGERS_RANGES, MAX_ALLOWED_HOSTS, MAX_ALLOWED_ORIGINS, type ManagersSettings, type TerminalInput,
} from "./config.managers.ts";

// Validation of the managers keys; re-exported by config.managers.ts. Only used inside functions, so the import cycle is safe.

const ORIGIN_RE = /^https?:\/\/\S+$/;
const TERMINAL_INPUTS: readonly unknown[] = ["loopback", "paired"] satisfies TerminalInput[];
type NumKey = keyof typeof MANAGERS_RANGES;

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
  const autopilot = raw.autopilot;
  if (autopilot !== undefined) typeof autopilot === "boolean" ? (settings.autopilot = autopilot) : bad("autopilot", "must be a boolean");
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
  const input = raw.terminalInput;
  if (input !== undefined) TERMINAL_INPUTS.includes(input) ? (settings.terminalInput = input as TerminalInput) : bad("terminalInput", 'must be "loopback" or "paired"');
  return { settings, warnings };
}
