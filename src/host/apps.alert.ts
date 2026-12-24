import { readdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadConfigSync } from "../config/config.store.ts";
import { fmtIdle } from "../machine/apps.score.ts";
import { clearHeld, HOLD_EPISODE_GAP_MS, heldFilePath, markAlerted, readHeld } from "../policy/worker.held.ts";
import { runningWorkers } from "../policy/worker.governor.ts";
import type { AppsView } from "../server/machine.types.ts";

/** A memory-bound hold this long (and still going) is told to the owner on Telegram, once per episode. */
export const HOLD_ALERT_MS = 10 * 60_000;
/** Inclusive bounds, in minutes, of the hand-edited `telegram.memoryAlertMin` in config.json. */
const ALERT_MIN_RANGE = [1, 15] as const;
const MS_PER_MIN = 60_000;
const GIB = 1024 ** 3;
const HELD_SUFFIX = ".held.json";
export const ALERT_TITLE = "Workers waiting for memory";

/** What the alert acts on; every piece is injectable for tests. */
export interface HoldAlertDeps {
  ownerAlert: (title: string, body: string) => string | undefined;
  scan: () => Promise<AppsView>;
  log: (line: string) => void;
  now?: () => number;
  /** Minutes before the alert; default reads `telegram.memoryAlertMin` from config.json, else 10. */
  alertMs?: () => number;
  /** Privacy mode: the alert leaves out the app's name. Default reads `dashboardPrivacy` from config. */
  privacy?: () => boolean;
  /** The alert goes out through this machine's own bot and `/apps` there can close an app. Default: no. */
  telegramClose?: () => boolean;
  /** Manager ids that have a marker; default lists the marker files. */
  managerIds?: () => string[];
}

/** The alert delay: the owner's hand-edited `telegram.memoryAlertMin` when it is a whole number from 1 to 15 (an episode is dropped after 15 quiet minutes, so a longer delay would never fire), else 10 minutes. */
export function alertDelayMs(): number {
  const v = (loadConfigSync().telegram as { memoryAlertMin?: unknown } | undefined)?.memoryAlertMin;
  return typeof v === "number" && Number.isInteger(v) && v >= ALERT_MIN_RANGE[0] && v <= ALERT_MIN_RANGE[1] ? v * MS_PER_MIN : HOLD_ALERT_MS;
}

/** True when the dashboard is set to privacy mode in config.json (the host cannot see a runtime `--privacy`). */
export const privacyOn = (): boolean => loadConfigSync().dashboardPrivacy === true;

const markedManagers = (): string[] => {
  try {
    return readdirSync(dirname(heldFilePath("x"))).filter((f) => f.endsWith(HELD_SUFFIX)).map((f) => f.slice(0, -HELD_SUFFIX.length));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
};

/** At most this many apps are offered by Telegram `/apps`. */
const APPS_OFFERED = 3;
const NAME_MAX = 40;

/** The apps `/apps` offers, those that free room for a worker first; the alert picks from the same list. */
export const offeredApps = (view: AppsView): AppsView["apps"] =>
  view.apps.filter((a) => a.suggest).sort((a, b) => Number(b.suggest!.extraWorkers > 0) - Number(a.suggest!.extraWorkers > 0)).slice(0, APPS_OFFERED);

/** An app's name is data: one short line without markup, links or commands (U+2024 stands in for a dot between letters, which would make a link). */
export function safeName(name: string): string {
  const line = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>[\]*_`~|\\/@#]+/gu, " ").replace(/(?<=[\p{L}\p{N}-])\.(?=\p{L})/gu, "․").replace(/\s+/g, " ").trim();
  return (line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1)}…` : line) || "?";
}

/** The alert text: how long, how much memory, and the best app to close if there is one. No button: closing happens on the dashboard, on this computer, or through `/apps` (`telegramClose`). */
export function alertBody(minutes: number, view: AppsView, privacy = false, telegramClose = false): string {
  const free = `${(view.availableBytes / GIB).toFixed(1)} GB free`;
  const best = offeredApps(view).find((a) => a.suggest!.extraWorkers > 0);
  const wait = `A worker has waited ${minutes} min for memory (${free}).`;
  // Privacy mode: `/apps` offers no buttons, so it is not named.
  const where = telegramClose && !privacy ? "Send /apps here to close it." : "Close it from the dashboard on this computer: Machine › Apps using memory.";
  if (!best) return `${wait} No idle app is safe to suggest closing. Free memory yourself, or wait for a worker to finish.`;
  const idle = best.idleMin === null ? "" : `idle ${fmtIdle(best.idleMin)}, `;
  return `${wait} Closing ${privacy ? "one idle app" : safeName(best.name)} (${idle}~${(best.freedBytes / GIB).toFixed(1)} GB) would allow ${best.suggest!.extraWorkers} more. ${where}`;
}

/**
 * One tick (the host runs it every minute): for each manager with a long memory-bound hold that is still going, tell the owner once.
 * A marker that is no longer memory-bound, or whose manager now runs fewer workers than the cap, is removed. Errors are logged, never thrown.
 */
export async function holdAlertTick(d: HoldAlertDeps): Promise<void> {
  const now = (d.now ?? Date.now)();
  const needed = (d.alertMs ?? alertDelayMs)();
  for (const id of (d.managerIds ?? markedManagers)()) {
    try {
      const held = readHeld(id);
      if (!held) continue;
      if (!held.memoryBound || now - held.last > HOLD_EPISODE_GAP_MS) { clearHeld(id); continue; }
      if (held.alerted !== undefined || now - held.since < needed) continue;
      const view = await d.scan();
      if (view.error || !view.supported) continue; // nothing to suggest: no alert, and the hold stays on record
      if (runningWorkers(id, now).length < view.cap) { clearHeld(id); continue; }
      const result = d.ownerAlert(ALERT_TITLE, alertBody(Math.floor((now - held.since) / MS_PER_MIN), view, (d.privacy ?? privacyOn)(), d.telegramClose?.() ?? false));
      if (result !== "refused") markAlerted(id, now);
    } catch (err) {
      d.log(`memory hold alert for manager ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
