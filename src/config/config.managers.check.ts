import { isIP } from "node:net";
import { SOUND_ID_RE, SOUND_KEYS, SOUND_VOLUME_RANGE } from "../sounds/sounds.types.ts";
import { NAME_STYLES, type NameStyle } from "./config.namestyle.ts";
import type { Config } from "./config.store.ts";
import {
  LATELY_KINDS, MANAGERS_DEFAULTS, MANAGERS_RANGES, OWNER_CALLED_RE, OWNER_LANGUAGE_RE, MAX_ALLOWED_HOSTS, MAX_ALLOWED_ORIGINS, type LatelyKind, type ManagersSettings, type TerminalInput,
} from "./config.managers.ts";

// Validation of the managers keys; re-exported by config.managers.ts. Only used inside functions, so the import cycle is safe.

const ORIGIN_RE = /^https?:\/\/\S+$/;
const TERMINAL_INPUTS: readonly unknown[] = ["loopback", "paired"] satisfies TerminalInput[];
type NumKey = keyof typeof MANAGERS_RANGES;

const isStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const HOSTNAME_RE = /^(?=.{1,253}$)[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?)*$/;
/** A DNS name or an IP address, nothing else: no scheme, path, space or wildcard. `[::1]` and `name:port` are taken for allowed Host names. */
export function isHostName(v: string, withPort = false): boolean {
  let h = v;
  if (withPort) {
    const m = v.match(/^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/);
    if (!m) return false;
    h = m[1]!.replace(/^\[|\]$/g, "");
    if (m[2] !== undefined && Number(m[2]) > 65_535) return false;
  }
  return isIP(h) !== 0 || HOSTNAME_RE.test(h);
}
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);

/** Resolves every managers key from config: out-of-range numbers clamp, anything else invalid falls back to the default; never throws. */
export function managersSettings(config: Partial<Config>): { settings: ManagersSettings; warnings: string[] } {
  const raw = config as Record<string, unknown>;
  const warnings: string[] = [];
  const settings: ManagersSettings = { ...MANAGERS_DEFAULTS, allowedHosts: [], allowedOrigins: [], memoryLatelyHidden: [] };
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
  const drive = raw.drive;
  if (drive !== undefined) typeof drive === "boolean" ? (settings.drive = drive) : bad("drive", "must be a boolean");
  const host = raw.dashboardHost;
  if (host !== undefined) isStr(host) && isHostName(host.trim()) ? (settings.dashboardHost = host.trim()) : bad("dashboardHost", "must be a host name or an IP address");
  const hosts = raw.allowedHosts;
  if (hosts !== undefined) {
    if (isStrList(hosts) && hosts.length <= MAX_ALLOWED_HOSTS && hosts.every((h) => isHostName(h.trim(), true))) settings.allowedHosts = hosts.map((h) => h.trim());
    else bad("allowedHosts", `must be an array of at most ${MAX_ALLOWED_HOSTS} host names or IP addresses (name or name:port)`);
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
  const style = raw.nameStyle;
  if (style !== undefined) NAME_STYLES.includes(style as NameStyle) ? (settings.nameStyle = style as NameStyle) : bad("nameStyle", 'must be "people", "en" or "id"');
  for (const key of Object.values(SOUND_KEYS)) {
    const id = raw[key];
    if (id === undefined) continue;
    if (id === null) { settings[key] = null; continue; } // the owner turned it off: that wins over a desktop default
    typeof id === "string" && SOUND_ID_RE.test(id) ? (settings[key] = id) : bad(key, 'must be a sound id such as "system:Glass" or "custom:ding.mp3"');
  }
  const volume = raw.soundVolume;
  if (volume !== undefined) {
    const [min, max] = SOUND_VOLUME_RANGE;
    typeof volume === "number" && volume >= min && volume <= max ? (settings.soundVolume = volume) : bad("soundVolume", `must be a number from ${min} to ${max}`);
  }
  const lang = raw.ownerLanguage;
  if (lang !== undefined && lang !== null) typeof lang === "string" && OWNER_LANGUAGE_RE.test(lang) ? (settings.ownerLanguage = lang) : bad("ownerLanguage", "must be 2-40 letters, spaces or hyphens, such as \"id\" or \"Indonesian\"");
  for (const key of ["ownerAddress", "ownerName"] as const) {
    const called = raw[key];
    if (called === undefined || called === null) continue;
    typeof called === "string" && OWNER_CALLED_RE.test(called) ? (settings[key] = called) : bad(key, "must be 1-24 letters, spaces, dots, hyphens or apostrophes, such as \"Bu\" or \"Sari\"");
  }
  const approvals = raw.managerApprovals;
  if (approvals !== undefined) typeof approvals === "boolean" ? (settings.managerApprovals = approvals) : bad("managerApprovals", "must be a boolean");
  const blockAds = raw.browserBlockAds;
  if (blockAds !== undefined) typeof blockAds === "boolean" ? (settings.browserBlockAds = blockAds) : bad("browserBlockAds", "must be a boolean");
  const atOnce = raw.answerAtOnce;
  if (atOnce !== undefined) typeof atOnce === "boolean" ? (settings.answerAtOnce = atOnce) : bad("answerAtOnce", "must be a boolean");
  const lately = raw.memoryLatelyHidden;
  if (lately !== undefined) {
    if (Array.isArray(lately) && lately.every((k) => LATELY_KINDS.includes(k as LatelyKind))) settings.memoryLatelyHidden = lately as LatelyKind[];
    else bad("memoryLatelyHidden", `must be an array of ${LATELY_KINDS.join(", ")}`);
  }
  return { settings, warnings };
}
