import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import { checkScreenshotDir, expandHome } from "./telegram.photo.file.ts";
import { SCREENSHOT_MODES, TG_KINDS, type ScreenshotMode, type TelegramSettings, type TgKind } from "./telegram.types.ts";

const MINUTES_PER_DAY = 1440;
/** Inclusive [min, max] of `telegram.summaryEveryMin`. */
export const TELEGRAM_RANGES = { summaryEveryMin: [30, MINUTES_PER_DAY] } as const;

/** Defaults: on, every kind but `other`, no quiet hours, a summary every 4 h, the most recent manager. */
export const TELEGRAM_DEFAULTS: TelegramSettings = {
  enabled: true,
  kinds: TG_KINDS.filter((k) => k !== "other"),
  quietHours: null,
  summaryEveryMin: 240,
  managerId: null,
  screenshots: "send",
  screenshotDirs: [],
  screenshotDefaults: true,
  reminders: true,
  morning: true,
  closeApps: false,
};

/** Most screenshot folders kept; more are dropped on read. */
export const SCREENSHOT_DIRS_MAX = 10;

const QUIET_RE = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

/** Start and end minute of day of a valid "HH:MM-HH:MM", else null. */
function quietSpan(v: unknown): [number, number] | null {
  const m = typeof v === "string" ? QUIET_RE.exec(v) : null;
  return m ? [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])] : null;
}

const isKind = (v: unknown): v is TgKind => (TG_KINDS as readonly unknown[]).includes(v);
const isMode = (v: unknown): v is ScreenshotMode => (SCREENSHOT_MODES as readonly unknown[]).includes(v);
const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

/** The effective settings: a saved value of the wrong shape reads as the default; unknown kinds are dropped. */
export function telegramSettings(c: Config): TelegramSettings {
  const raw = c.telegram ?? {};
  const D = TELEGRAM_DEFAULTS;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : D.enabled,
    kinds: Array.isArray(raw.kinds) ? raw.kinds.filter(isKind) : D.kinds,
    quietHours: quietSpan(raw.quietHours) ? raw.quietHours! : raw.quietHours === null ? null : D.quietHours,
    summaryEveryMin: raw.summaryEveryMin === null ? null : inRange(raw.summaryEveryMin, TELEGRAM_RANGES.summaryEveryMin) ? raw.summaryEveryMin : D.summaryEveryMin,
    managerId: typeof raw.managerId === "string" && raw.managerId ? raw.managerId : D.managerId,
    screenshots: isMode(raw.screenshots) ? raw.screenshots : D.screenshots,
    screenshotDirs: Array.isArray(raw.screenshotDirs) ? raw.screenshotDirs.map((d) => expandHome(d)).filter((d): d is string => !!d && isAbsolute(d)).slice(0, SCREENSHOT_DIRS_MAX) : D.screenshotDirs,
    screenshotDefaults: typeof raw.screenshotDefaults === "boolean" ? raw.screenshotDefaults : D.screenshotDefaults,
    reminders: typeof raw.reminders === "boolean" ? raw.reminders : D.reminders,
    morning: typeof raw.morning === "boolean" ? raw.morning : D.morning,
    closeApps: raw.closeApps === true, // anything else is off
  };
}

/** True when `now` (local time) falls in the quiet hours; the span may wrap past midnight; an empty span is never quiet. */
export function inQuietHours(s: Pick<TelegramSettings, "quietHours">, now: Date): boolean {
  const span = quietSpan(s.quietHours);
  if (!span) return false;
  const [from, to] = span;
  const at = now.getHours() * 60 + now.getMinutes();
  return from < to ? at >= from && at < to : from > to ? at >= from || at < to : false;
}

async function checkQuietHours(v: string): Promise<void> {
  if (!quietSpan(v)) throw new CliError(`telegram.quietHours: expected HH:MM-HH:MM (24 h, local time), got "${v}"`);
}

const OWNER = "the dashboard's Telegram settings";

/** Settings table rows for `config list|get|set`. All owner-only (H1): they decide what reaches the owner's phone and who answers. */
export const TELEGRAM_SETTINGS: readonly Setting[] = [
  { key: "telegram.enabled", type: "bool", default: TELEGRAM_DEFAULTS.enabled, summary: "Use the Telegram owner channel (notifications and messages to the manager)", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).enabled },
  { key: "telegram.kinds", type: "list", values: TG_KINDS, default: TELEGRAM_DEFAULTS.kinds, summary: `Message kinds sent to Telegram (${TG_KINDS.join(", ")})`, applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).kinds },
  { key: "telegram.quietHours", type: "text", nullable: true, default: null, summary: "Quiet hours, HH:MM-HH:MM local time: only urgent messages, silently (none = off)", applies: "now", ownerOnly: OWNER, check: checkQuietHours, get: (c) => telegramSettings(c).quietHours },
  { key: "telegram.summaryEveryMin", type: "int", range: TELEGRAM_RANGES.summaryEveryMin, nullable: true, default: TELEGRAM_DEFAULTS.summaryEveryMin, summary: "Minutes between progress summaries on Telegram (none = off)", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).summaryEveryMin },
  { key: "telegram.managerId", type: "text", nullable: true, default: null, summary: "Manager that receives your Telegram messages (none = the most recently active one)", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).managerId },
  { key: "telegram.screenshots", type: "text", values: SCREENSHOT_MODES, default: TELEGRAM_DEFAULTS.screenshots, summary: "Screenshots a manager sends you: send (the default: the picture arrives at once), ask (you tap Send first) or off", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).screenshots },
  { key: "telegram.screenshotDirs", type: "list", default: TELEGRAM_DEFAULTS.screenshotDirs, summary: `Extra folders a screenshot may be sent from (absolute, up to ${SCREENSHOT_DIRS_MAX})`, applies: "now", ownerOnly: OWNER, check: async (d) => void checkScreenshotDir(d), get: (c) => telegramSettings(c).screenshotDirs },
  { key: "telegram.screenshotDefaults", type: "bool", default: TELEGRAM_DEFAULTS.screenshotDefaults, summary: "Allow screenshots from ~/.claude-manager/screenshots, the browser's shots and your project folders (off = only your own folders)", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).screenshotDefaults },
  { key: "telegram.reminders", type: "bool", default: TELEGRAM_DEFAULTS.reminders, summary: "Send each reminder with a time to Telegram when it comes due (off = only reminders made in a Telegram chat)", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).reminders },
  { key: "telegram.morning", type: "bool", default: TELEGRAM_DEFAULTS.morning, summary: "One Telegram message in the morning: what finished overnight, what waits for you, the cost and today's plan (only on days with something to say)", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).morning },
  { key: "telegram.closeApps", type: "bool", default: TELEGRAM_DEFAULTS.closeApps, summary: "Close an idle app on this computer with two taps in your private Telegram chat (off until you turn it on)", applies: "now", ownerOnly: OWNER, get: (c) => telegramSettings(c).closeApps },
];
