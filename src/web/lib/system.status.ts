import { words } from "../../lang/lang.ts";
import type { SyncMeta, SyncStep } from "../../server/dashboard.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtDuration } from "./format.ts";
import type { LineView } from "./line.ts";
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

const SAY = words(
  {
    /** What a tick step does, in plain words ("Stuck on …"). */
    step: {
      ingest: "reading new Claude Code transcripts", sleep: "ending sleep mode", engine: "checking the managers engine",
      budget: "sending budget limits to the engine", archive: "closing archived chats",
    } satisfies Record<SyncStep, string>,
    connecting: "Connecting…", syncFailed: "Sync failed", stalled: (age: string) => `Sync stalled · ${age}`, syncing: "Syncing…", synced: (age: string) => `Synced ${age} ago`,
    waiting: "Waiting for the first answer from the dashboard.",
    failed: (error: string | null | undefined, every: string) => `The last sync failed: ${error}. It retries every ${every}.`,
    upToDate: "Up to date.", upToDateNotes: (notes: string) => `Up to date, with notes: ${notes}`,
    stepFor: (step: string, age: string) => `${step} for ${age}`,
    catching: (step: string | null) => `Catching up: the sync is ${step}, so the next import waits for it.`,
    stuck: (step: string) => `Stuck ${step}. Nothing new is imported until it finishes; restarting the engine usually clears it.`,
    none: (age: string) => `No sync has finished for ${age} and none is running. The dashboard process may be busy; check it on Machine.`,
    degraded: "Degraded", stopped: "Stopped", starting: "Starting", running: "Running", reconnecting: "Reconnecting…",
    away: "The dashboard does not answer right now. This page keeps what it shows and is up to date again by itself once the connection is back.",
  },
  {
    step: {
      ingest: "membaca transkrip Claude Code baru", sleep: "mengakhiri mode tidur", engine: "memeriksa layanan latar belakang",
      budget: "mengirim batas biaya ke layanan latar belakang", archive: "menutup chat yang diarsipkan",
    },
    connecting: "Menyambung…", syncFailed: "Sinkron gagal", stalled: (age) => `Sinkron macet · ${age}`, syncing: "Menyinkronkan…", synced: (age) => `Sinkron ${age} lalu`,
    waiting: "Menunggu jawaban pertama dari dashboard.",
    failed: (error, every) => `Sinkron terakhir gagal: ${error}. Dicoba lagi tiap ${every}.`,
    upToDate: "Sudah terbaru.", upToDateNotes: (notes) => `Sudah terbaru, dengan catatan: ${notes}`,
    stepFor: (step, age) => `${step} selama ${age}`,
    catching: (step) => `Menyusul: sinkron sedang ${step}, jadi impor berikutnya menunggu.`,
    stuck: (step) => `Macet saat ${step}. Tidak ada yang baru diimpor sebelum selesai; memulai ulang layanan latar belakang biasanya mengatasinya.`,
    none: (age) => `Sudah ${age} tidak ada sinkron yang selesai dan tidak ada yang berjalan. Proses dashboard mungkin sibuk; periksa di Machine.`,
    degraded: "Terganggu", stopped: "Berhenti", starting: "Memulai", running: "Berjalan", reconnecting: "Menyambung lagi…",
    away: "Dashboard sedang tidak menjawab. Halaman ini tetap menampilkan isinya dan diperbarui sendiri begitu tersambung lagi.",
  },
);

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
  const t = SAY();
  if (s === "connecting") return t.connecting;
  if (s === "failed") return t.syncFailed;
  if (s === "stalled") return t.stalled(age);
  return s === "syncing" ? t.syncing : t.synced(age);
}

/** The sync state in plain words, with the real reason when it is not fine; for the popover and the top-bar chip. */
export function syncExplain(meta: SyncMeta | undefined, now: number): string {
  const s = syncState(meta, now);
  const t = SAY();
  if (s === "connecting") return t.waiting;
  if (s === "failed") return t.failed(meta?.error, fmtDuration(meta?.interval_ms ?? 0));
  if (s === "ok") return meta?.warnings.length ? t.upToDateNotes(meta.warnings.join("; ")) : t.upToDate;
  const step = meta?.busy ? t.stepFor(t.step[meta.busy.step], fmtDuration(stepAge(meta, now))) : null;
  if (s === "syncing") return t.catching(step);
  return step ? t.stuck(step) : t.none(fmtDuration(ageOf(meta, now)));
}

export type SystemKey = "running" | "starting" | "stopped" | "degraded" | "reconnecting";

export interface SystemStatus { key: SystemKey; label: string; tone: ToneKey; /** Healthy: the dot pulses (motion-safe). */ live: boolean }

const status = (key: SystemKey, label: string, tone: ToneKey, live = false): SystemStatus => ({ key, label, tone, live });

/** Once the line is back, the sync's last known age still counts the time without it; the first answer has this long to replace it. */
export const FIRST_NEWS_MS = 10_000;

/** Whether the signs say "Reconnecting…" instead of what was last known: the line is lost, or just back with no news yet. */
export const isAway = (line: LineView, meta: SyncMeta | undefined, now: number): boolean =>
  line.lost || (line.backAt !== undefined && now - line.backAt < FIRST_NEWS_MS && (meta?.received_at ?? line.backAt) < line.backAt && syncState(meta, now) === "stalled");

/** The one status while the line is lost. It mends itself, so it is never red. */
export const awayStatus = (): SystemStatus => status("reconnecting", SAY().reconnecting, "warning");
export const awayExplain = (): string => SAY().away;

/** One status for the engine and the sync together: trouble in either wins, a stop the owner made is neutral. */
export function systemStatus(host: HostState, sync: SyncState, hasWarnings = false): SystemStatus {
  const t = SAY();
  if (sync === "failed") return status("degraded", t.degraded, "danger");
  if (host === "stopped") return status("stopped", t.stopped, "neutral");
  if (host === "down") return status("stopped", t.stopped, "warning");
  if (host === "error" || sync === "stalled" || hasWarnings) return status("degraded", t.degraded, "warning");
  if (host === "checking" || sync === "connecting") return status("starting", t.starting, "info");
  return status("running", t.running, "success", true);
}
