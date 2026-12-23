import type { SyncMeta, SyncStep } from "../../server/dashboard.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration } from "./format.ts";
import { ManagersApiError } from "./managers.client.ts";

// The sidebar's System card: one status for the managers engine (host) and the dashboard's background sync. Pure: `now` is passed in.

/** A late sync is "syncing" (not "ok") after this many missed intervals. */
export const SYNC_STALL_FACTOR = 3;
/** With no step running, a sync this old (or 3 intervals, if longer) counts as stalled. */
export const SYNC_IDLE_STALL_MS = 60_000;
/** A tick step running this long counts as stuck: it holds up every ingest behind it. */
export const SYNC_STEP_STUCK_MS = 60_000;
/** Ingest gets longer: a first run, or a large backlog of transcripts, can take minutes. */
export const SYNC_INGEST_STUCK_MS = 5 * 60_000;

export type HostState = "checking" | "up" | "down" | "stopped" | "error";

/** Host health from the shared inbox fetch: a 503 asking to start the host is "down", one the owner caused is "stopped". */
export function hostState(error: Error | null, loaded: boolean): HostState {
  if (error instanceof ManagersApiError && (error.startHost || error.stoppedByOwner)) return error.stoppedByOwner ? "stopped" : "down";
  return error ? "error" : loaded ? "up" : "checking";
}

export type SyncState = "connecting" | "ok" | "syncing" | "stalled" | "failed";

/** What a tick step does, in plain words ("Stuck on …"). */
export const STEP_TEXT: Record<SyncStep, string> = {
  ingest: "reading new Claude Code transcripts",
  sleep: "ending sleep mode",
  engine: "checking the managers engine",
  budget: "sending budget limits to the engine",
  archive: "closing archived chats",
};

/**
 * A server-measured age plus the time since the page received it (both on one clock each), so a skewed client clock
 * changes nothing. An older server without the ages falls back to its timestamp against the client clock.
 */
const aged = (meta: SyncMeta, serverMs: number | undefined, iso: string, now: number) =>
  serverMs !== undefined && meta.received_at !== undefined ? serverMs + Math.max(0, now - meta.received_at) : now - Date.parse(iso);
const ageOf = (meta: SyncMeta | undefined, now: number) => (meta?.synced_at ? aged(meta, meta.synced_age_ms, meta.synced_at, now) : NaN);
const stepAge = (meta: SyncMeta | undefined, now: number) => (meta?.busy ? aged(meta, meta.busy.age_ms, meta.busy.since, now) : NaN);

/**
 * State of the background sync for `meta` at `now`. A late sync while a step is still running (and not stuck) is
 * "syncing": a tick that overran the interval, which skips the next ticks until it ends, is not a stall.
 */
export function syncState(meta: SyncMeta | undefined, now: number): SyncState {
  if (!meta) return "connecting";
  if (meta.error) return "failed";
  const age = ageOf(meta, now);
  if (Number.isNaN(age)) return "connecting";
  if (age <= SYNC_STALL_FACTOR * meta.interval_ms) return "ok";
  if (meta.busy) return stepAge(meta, now) < (meta.busy.step === "ingest" ? SYNC_INGEST_STUCK_MS : SYNC_STEP_STUCK_MS) ? "syncing" : "stalled";
  return age < Math.max(SYNC_IDLE_STALL_MS, SYNC_STALL_FACTOR * meta.interval_ms) ? "ok" : "stalled";
}

/** One short line for the card and the rail tooltip: "Synced 20s ago", "Sync stalled · 2m". */
export function syncSummary(meta: SyncMeta | undefined, now: number): string {
  const s = syncState(meta, now);
  const age = fmtDuration(ageOf(meta, now));
  if (s === "connecting") return "Connecting…";
  if (s === "failed") return "Sync failed";
  if (s === "stalled") return `Sync stalled · ${age}`;
  return s === "syncing" ? "Syncing…" : `Synced ${age} ago`;
}

/** The sync state in plain words, with the real reason when it is not fine; for the popover and the top-bar chip. */
export function syncExplain(meta: SyncMeta | undefined, now: number): string {
  const s = syncState(meta, now);
  if (s === "connecting") return "Waiting for the first answer from the dashboard.";
  if (s === "failed") return `The last sync failed: ${meta?.error}. It retries every ${fmtDuration(meta?.interval_ms ?? 0)}.`;
  if (s === "ok") return meta?.warnings.length ? `Up to date, with notes: ${meta.warnings.join("; ")}` : "Up to date.";
  const step = meta?.busy ? `${STEP_TEXT[meta.busy.step]} for ${fmtDuration(stepAge(meta, now))}` : null;
  if (s === "syncing") return `Catching up: the sync is ${step}, so the next import waits for it.`;
  return step
    ? `Stuck ${step}. Nothing new is imported until it finishes; restarting the engine usually clears it.`
    : `No sync has finished for ${fmtDuration(ageOf(meta, now))} and none is running. The dashboard process may be busy; check it on Machine.`;
}

export type SystemKey = "running" | "starting" | "stopped" | "degraded";

export interface SystemStatus { key: SystemKey; label: string; tone: ToneKey; /** Healthy: the dot pulses (motion-safe). */ live: boolean }

const status = (key: SystemKey, label: string, tone: ToneKey, live = false): SystemStatus => ({ key, label, tone, live });

/** One status for the engine and the sync together: trouble in either wins, a stop the owner made is neutral. */
export function systemStatus(host: HostState, sync: SyncState, hasWarnings = false): SystemStatus {
  if (sync === "failed") return status("degraded", "Degraded", "danger");
  if (host === "stopped") return status("stopped", "Stopped", "neutral");
  if (host === "down") return status("stopped", "Stopped", "warning");
  if (host === "error" || sync === "stalled" || hasWarnings) return status("degraded", "Degraded", "warning");
  if (host === "checking" || sync === "connecting") return status("starting", "Starting", "info");
  return status("running", "Running", "success", true);
}
