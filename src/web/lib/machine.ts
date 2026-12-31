import { useCallback, useEffect, useState } from "react";
import { PROFILE_TRASH_ITEM, type CleanupId, type CleanupPreview, type CleanupResult, type KillResult, type ProcRow, type RestoreResult, type TrashView, type UsageView } from "../../server/machine.types.ts";
import type { MachineResponse } from "../../server/machine.api.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { fmtFixed } from "./format.ts";
import { startVisiblePoll } from "./poll.visible.ts";

const MB_PER_GB = 1024;

/** Memory in MB: "340 MB", or "1.2 GB" from 1 GB up ("1,2 GB" in Indonesian). */
export const fmtMb = (mb: number): string => (mb >= MB_PER_GB ? `${fmtFixed(mb / MB_PER_GB)} GB` : `${Math.round(mb)} MB`);

// ---- Machine page (v0.9.0) ----

/** Polling periods: system while visible, usage while a scan runs. */
export const SYSTEM_POLL_MS = 5_000;
export const SCAN_POLL_MS = 3_000;
const BASE = "/api/machine";
const MS_PER_DAY = 86_400_000;
const BYTES = 1024;
const PCT = 100;
/** Machine routes ignore If-Match; the shared sender wants some value. */
const ANY = "*";
const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

/** `/api/machine/processes` answer; `procs` arrives with the classifier (v0.9.0). */
export type ProcsView = MachineResponse & { procs?: ProcRow[] };

/** Bytes as "512 B", "1.4 MB", "2.0 GB". */
export function fmtBytes(n: number): string {
  let v = Math.max(0, n);
  let u = 0;
  while (v >= BYTES && u < BYTE_UNITS.length - 1) { v /= BYTES; u++; }
  return `${u === 0 ? Math.round(v) : fmtFixed(v)} ${BYTE_UNITS[u]}`;
}

/** Share of `total` in whole percent, clamped to 0-100. */
export const pctOf = (part: number, total: number): number => (total > 0 ? Math.min(PCT, Math.max(0, Math.round((part / total) * PCT))) : 0);

/** Whole days left until `iso`, never below 0. */
export const daysLeft = (iso: string, now: number): number => Math.max(0, Math.ceil((Date.parse(iso) - now) / MS_PER_DAY));

/**
 * What deleting `batch` ("all" or one id) covers. `profiles`: how many browser profiles go with it, null when none do.
 * With `keepProfiles` their batches stay: `bytes` leaves them out and `kept` says that some stayed.
 */
export function trashScope(view: TrashView | null | undefined, batch: string, keepProfiles = false): { bytes: number; profiles: number | null; kept: boolean } {
  const inScope = (view?.batches ?? []).filter((b) => batch === "all" || b.id === batch);
  const logins = inScope.filter((b) => b.item === PROFILE_TRASH_ITEM);
  const total = (batch === "all" ? view?.totalBytes : inScope[0]?.bytes) ?? 0;
  if (keepProfiles) return { bytes: total - logins.reduce((n, b) => n + b.bytes, 0), profiles: null, kept: logins.length > 0 };
  return { bytes: total, profiles: logins.length ? logins.reduce((n, b) => n + b.count, 0) : null, kept: false };
}

/** Readable text for a failed machine write (the server's message, or the thrown one). */
export const machineError = (err: unknown): string => (err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err));

/** "Older than" choices; `r` means Claude Code's own cleanupPeriodDays (the server default). */
export const OLDER_THAN = ["7", "14", "30", "90", "r"] as const;

/** Preview request body: `r` omits `olderThanDays` so the server uses R. */
export const previewBody = (item: CleanupId, older: string) => (older === "r" ? { item } : { item, olderThanDays: Number(older) });

export const previewCleanup = (item: CleanupId, older: string) => sendJson<CleanupPreview>("POST", `${BASE}/cleanup/preview`, previewBody(item, older), ANY);
export const runCleanup = (planId: string) => sendJson<CleanupResult>("POST", `${BASE}/cleanup/run`, { planId, confirm: true }, ANY);
export const startScan = () => sendJson<UsageView>("POST", `${BASE}/scan`, {}, ANY);
export const restoreBatch = (batch: string) => sendJson<RestoreResult>("POST", `${BASE}/trash/restore`, { batch }, ANY);
export const emptyTrash = (batch: string, keepProfiles = false) =>
  sendJson<TrashView>("DELETE", `${BASE}/trash`, { batch, confirm: true, ...(keepProfiles && { keepProfiles }) }, ANY);
export const killProcs = (rows: readonly ProcRow[]) =>
  sendJson<KillResult[]>("POST", `${BASE}/kill`, { targets: rows.map((p) => ({ pid: p.pid, startedAt: p.startedAt })), confirm: true }, ANY);

/** A counter that moves every `ms` while the tab is visible and `on` (stops when hidden, bumps once on return); `bump` forces an immediate refetch. */
export function usePoll(ms: number, on = true): [number, () => void] {
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!on) return;
    return startVisiblePoll(bump, ms);
  }, [ms, on, bump]);
  return [tick, bump];
}
