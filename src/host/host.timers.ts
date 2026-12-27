import { loadConfig } from "../config/config.store.ts";
import { configuredLanguage } from "../telegram/telegram.lang.ts";
import type { SayFacts } from "../needs/needs.types.ts";
import type { PrimaryAction } from "./health.ts";
import { APPS_SAMPLE_MS, sampleFront } from "../machine/apps.activity.ts";
import { sampleLoad } from "../machine/load.history.ts";
import { scanApps } from "../machine/apps.scan.ts";
import { holdAlertTick } from "./apps.alert.ts";
import { lessonsTick } from "../lessons/lessons.learn.ts";
import { scanOwnerSignals } from "../brain/brain.learn.owner.ts";
import { refreshPacks } from "../pack/pack.build.ts";
import { cleanProjectsTick } from "../projects/projects.clean.run.ts";
import { WATCH_INTERVAL_MS } from "../supervise/watchdog.rules.ts";
import type { AutopilotWake } from "./autopilot.wake.ts";
import { storageTick } from "../attachments/attachments.clean.ts";
import { sweepOrphanBlobs } from "../attachments/attachments.trash.ts";
import { STORAGE_TICK_MS } from "../attachments/storage.types.ts";
import { sweepUploads, UPLOAD_SWEEP_MS, UPLOAD_TTL_MS } from "./chat.attachments.ts";
import { DRIVE_TICK_MS, type DriveWake } from "./drive.wake.ts";
import type { ConnectionWiring } from "./connection.wiring.ts";
import type { HostBudget } from "./host.budget.ts";
import { Condenser } from "./host.condenser.ts";
import { markTick, startLagWatch } from "./host.lag.ts";
import { missingOf, READY_PROBE } from "../jobs/job.ready.ts";
import { JOB_INTERVAL_MS, jobTick, registerJobTick, type JobTickDeps } from "./job.tick.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import { MARKET_REFRESH_INTERVAL_MS, marketRefreshTick } from "./market.refresh.tick.ts";
import { readMarker, writeMarker } from "../update/update.auto.ts";
import { readUpdateRun, updateNoticeTick } from "../update/update.notice.ts";
import { notifyDueReminders, runNotify } from "./notify.ts";
import { tidyTaskLists } from "./task.list.tidy.ts";
import { TOKEN_WATCH_MS, tokenTick } from "./token.tick.ts";

// The host daemon's recurring timers (`host serve` starts them, `onStopping` clears them). Host side only: the hook never imports this.

/** Worktree cleanup of the project list: a minute after start, then daily. */
const PROJECTS_CLEAN_BOOT_DELAY_MS = 60_000;
const PROJECTS_CLEAN_INTERVAL_MS = 24 * 60 * 60_000;
/** The chat-image storage tick: 90 s after start (catches up after downtime: every age is a stored time), then every STORAGE_TICK_MS. */
const STORAGE_BOOT_DELAY_MS = 90_000;
/** Idle-reap check and vault copy of running managers (PLAN/10 §5.4, §7.2). */
export const REAP_INTERVAL_MS = 60_000;
export const VAULT_COPY_INTERVAL_MS = 60_000;
/** How often due reminders are swept; each newly due one notifies the owner once. */
export const REMINDER_INTERVAL_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
let lastSampleError = "";
/** Logs a failing sample once per distinct message, so a broken `lsappinfo` doesn't fill the log every minute. */
const logOnce = (log: (line: string) => void, line: string) => { if (line !== lastSampleError) log(line); lastSampleError = line; };

/** What the timers act on; everything is the host's own, built before the timers start. */
export interface HostTimerDeps {
  reg: ManagerRegistry;
  log: (line: string) => void;
  notifyCommand: string[] | null;
  conn: ConnectionWiring;
  budget: HostBudget | undefined;
  wake: AutopilotWake;
  /** Drive: wakes idle managers that still have open tasks. */
  drive: DriveWake;
  /** The watchdog tick (`watchdogTicker`). */
  watch: () => Promise<void>;
  vaultCopy: (managerId: string) => void;
  refreshInstalls: () => Promise<void>;
  /** The owner's Telegram alert (a no-op result when no channel is paired). `news`: no emergency, so a Central bundles it. */
  ownerAlert: (title: string, body: string, news?: boolean) => string | undefined;
  /** `TelegramHost.closesApps`, for the memory alert's wording. */
  telegramClose: () => boolean;
  /** The `claude` binary of a scheduled request's light run. */
  claudeBin?: string;
  /** A telegram job's text to the owner's paired Telegram ("off" when not paired). */
  ownerText: JobTickDeps["ownerText"];
  /** One dismissable dashboard notice per code (the host's own `notice`). */
  notice: (code: string, message: string, action?: PrimaryAction, facts?: SayFacts) => void;
}

/** After a refused alert (nothing could be filed) nothing is tried again for this long. */
export const ALERT_RETRY_MS = 10 * 60_000;

/**
 * `ownerAlert` that backs off after a refusal: `tell` answers "refused" without trying until the time is up, for a
 * caller with its own "told" mark; `tellOrKeep` and `retry` are for one without (job alerts), kept in memory.
 * A send that throws counts as refused: it must not take the rest of its timer tick with it.
 */
export function patientAlert(send: HostTimerDeps["ownerAlert"], now: () => number = Date.now, log: (line: string) => void = () => undefined) {
  let until = 0;
  const unsent = new Map<string, string>();
  const tell = (title: string, body: string): string | undefined => {
    if (now() < until) return "refused";
    let result: string | undefined;
    try {
      result = send(title, body);
    } catch (err) {
      log(`owner alert failed, tried again later: ${msg(err)}`);
      result = "refused";
    }
    if (result === "refused") until = now() + ALERT_RETRY_MS;
    return result;
  };
  const tellOrKeep = (title: string, body: string): void => {
    if (tell(title, body) === "refused") unsent.set(title, body);
    else unsent.delete(title);
  };
  return { tell, tellOrKeep, retry: () => unsent.forEach((body, title) => tellOrKeep(title, body)) };
}

/** Starts every recurring host timer and returns them, so `onStopping` can clear them. */
export function hostTimers({ reg, log, notifyCommand, conn, budget, wake, drive, watch, vaultCopy, refreshInstalls, ownerAlert, telegramClose, ownerText, notice, claudeBin }: HostTimerDeps): ReturnType<typeof setInterval>[] {
  const news = (title: string, body: string) => ownerAlert(title, body, true); // job and update notices
  const jobAlert = patientAlert(news, Date.now, log), updateAlert = patientAlert(news, Date.now, log);
  const jobDeps: JobTickDeps = {
    registry: reg, log, loadConfig, budgetPaused: () => budget?.paused(null) ?? false,
    sessionSpendUsd: (id) => budget?.current()?.perManager[id]?.spentTodayUsd ?? null,
    notify: (text) => void runNotify(notifyCommand, { kind: "job", managerId: "jobs", title: text }).then((r) => !r.ok && log(`notify job: ${r.error}`)),
    announce: (title, body, { code, message, facts, href }) => {
      notice(code, message, { label: "Open job", verb: "open", args: { href } }, facts); // the dashboard's notice; Telegram and the OS notifier follow
      jobAlert.tellOrKeep(title, body);
      void runNotify(notifyCommand, { kind: "job", managerId: "jobs", title }).then((r) => !r.ok && log(`notify job: ${r.error}`));
    },
    ownerText,
    missingFor: (job) => missingOf(job, READY_PROBE),
    claudeBin,
    language: () => configuredLanguage(log),
  };
  registerJobTick(jobDeps); // Run now (`jobs.kick`) runs this same tick at once
  const condenser = new Condenser({ reg, paused: (id) => budget?.paused(id) ?? false, log });
  return [
    setTimeout(() => void cleanProjectsTick(log), PROJECTS_CLEAN_BOOT_DELAY_MS), // at host start, once the boot work is done
    startLagWatch(log),
    setInterval(() => (markTick("projects.clean"), void cleanProjectsTick(log)), PROJECTS_CLEAN_INTERVAL_MS),
    setInterval(() => (markTick("uploads.sweep"), sweepUploads(log), sweepOrphanBlobs(log, UPLOAD_TTL_MS)), UPLOAD_SWEEP_MS), // a blob left by a failed send gets the same grace as its upload
    setTimeout(() => void storageTick(log).catch((err: unknown) => log(`storage tick failed: ${msg(err)}`)), STORAGE_BOOT_DELAY_MS),
    setInterval(() => (markTick("storage"), void storageTick(log).catch((err: unknown) => log(`storage tick failed: ${msg(err)}`))), STORAGE_TICK_MS),
    setInterval(() => (markTick("watchdog"), lessonsTick(log, (id) => reg.list().find((m) => m.id === id)?.projectKey), void watch().catch((err: unknown) => log(`watchdog tick failed: ${msg(err)}`)),
      void scanOwnerSignals().then((r) => r.errors.forEach(log)).catch((err: unknown) => log(`owner signal scan failed: ${msg(err)}`))), WATCH_INTERVAL_MS),
    setInterval(() => (markTick("reap"), void Promise.resolve().then(() => refreshPacks(log)).catch((err: unknown) => log(`pack refresh failed: ${msg(err)}`)), reg.reconcileTick(), tidyTaskLists(reg.list().filter((m) => m.pid !== null).map((m) => m.sessionId ?? m.id), log), void condenser.tick().then(() => reg.reapTick()).catch((err: unknown) => log(`idle reap failed: ${msg(err)}`))), REAP_INTERVAL_MS), // packs: a few small files per minute
    setInterval(() => (markTick("reminders"), conn.expiryTick(), updateNoticeTick({ readRun: () => readUpdateRun(), readMarker: () => readMarker(), writeMarker: (m) => writeMarker(m), notice, ownerAlert: updateAlert.tell, log, now: Date.now }), void notifyDueReminders(notifyCommand, log).then((fired) => wake.reminders(fired))
      .catch((err: unknown) => log(`reminder wake failed: ${msg(err)}`))), REMINDER_INTERVAL_MS),
    setInterval(() => (markTick("tokens"), tokenTick({ managers: () => reg.list(), log })), TOKEN_WATCH_MS),
    setInterval(() => (markTick("drive"), void drive.tick().catch((err: unknown) => log(`drive tick failed: ${msg(err)}`))), DRIVE_TICK_MS),
    setInterval(() => (markTick("jobs"), jobAlert.retry(), void jobTick(jobDeps)), JOB_INTERVAL_MS),
    setInterval(() => (markTick("market"), void marketRefreshTick({
      log, notify: (text) => void runNotify(notifyCommand, { kind: "market", managerId: "market", title: text }).then((r) => !r.ok && log(`notify market: ${r.error}`)),
    })), MARKET_REFRESH_INTERVAL_MS),
    setInterval(() => (markTick("apps"), void sampleFront(Date.now()).catch((err: unknown) => logOnce(log, `front-app sample failed: ${msg(err)}`)),
      void holdAlertTick({ ownerAlert, telegramClose, scan: scanApps, log }).catch((err: unknown) => log(`memory hold alert tick failed: ${msg(err)}`)), // these two do nothing off macOS
      void sampleLoad(Date.now()).catch((err: unknown) => logOnce(log, `load sample failed: ${msg(err)}`))), APPS_SAMPLE_MS),
    setInterval(() => {
      markTick("vault.copy");
      reg.list().filter((m) => m.pid !== null).forEach((m) => vaultCopy(m.id));
      void refreshInstalls();
    }, VAULT_COPY_INTERVAL_MS),
  ];
}
