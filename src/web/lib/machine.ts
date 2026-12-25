import { useCallback, useEffect, useState } from "react";
import { KILLABLE, type CleanupId, type CleanupPreview, type CleanupResult, type KillResult, type ProcRow, type RestoreResult, type TrashView, type UsageView } from "../../server/machine.types.ts";
import type { MachineResponse } from "../../server/machine.api.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { fmtDuration, fmtFixed } from "./format.ts";
import { MACHINE_SAY, reasonText } from "./machine.words.ts";
import { startVisiblePoll } from "./poll.visible.ts";

const MB_PER_GB = 1024;

/** Memory in MB: "340 MB", or "1.2 GB" from 1 GB up ("1,2 GB" in Indonesian). */
export const fmtMb = (mb: number): string => (mb >= MB_PER_GB ? `${fmtFixed(mb / MB_PER_GB)} GB` : `${Math.round(mb)} MB`);

const MAX_REASON_CHARS = 80;

/** A scan error cut down for display: no "process scan: " prefix, at most 80 characters. */
export function shortReason(error: string): string {
  const s = error.replace(/^process scan:\s*/, "").trim();
  return s.length > MAX_REASON_CHARS ? `${s.slice(0, MAX_REASON_CHARS - 1)}…` : s;
}

/** The one-line Claude Code summary, e.g. "3 Claude Code processes · 1.2 GB"; null when none run. */
export function claudeLine(count: number, rssMb: number): string | null {
  return count > 0 ? `${count} Claude Code process${count === 1 ? "" : "es"} · ${fmtMb(rssMb)}` : null;
}

// ---- Machine page (v0.9.0) ----

/** Polling periods: system while visible, usage while a scan runs. */
export const SYSTEM_POLL_MS = 5_000;
export const SCAN_POLL_MS = 3_000;
const BASE = "/api/machine";
const MS_PER_SEC = 1000;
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

export interface ProcGroups { cm: ProcRow[]; managers: ProcRow[]; sessions: ProcRow[]; leftovers: ProcRow[]; zombies: ProcRow[] }

/** Splits process rows into the five page groups, their reasons in the language in use; only killable leftovers can be stopped. */
export function groupProcs(procs: readonly ProcRow[]): ProcGroups {
  const g: ProcGroups = { cm: [], managers: [], sessions: [], leftovers: [], zombies: [] };
  for (const row of procs) {
    const p = { ...row, why: reasonText(row.why) };
    if (p.killable && KILLABLE.includes(p.cls)) g.leftovers.push(p);
    else if (p.cls === "zombie") g.zombies.push(p);
    else if (p.cls === "interactive") g.sessions.push(p);
    else if (p.cls === "manager" || p.cls === "manager-child") g.managers.push(p);
    else g.cm.push(p);
  }
  return g;
}

const totalMb = (rows: readonly ProcRow[]) => rows.reduce((s, p) => s + p.rssMb, 0);

/** Confirm text for stopping one leftover process. */
export function stopText(p: ProcRow): string {
  const t = MACHINE_SAY();
  const head = `${t.stopOne(p.label, p.pid, fmtMb(p.rssMb), fmtDuration(p.ageSec * MS_PER_SEC))} ${t.killTail}`;
  return p.cls === "claude-detached" ? `${head} ${t.detached}` : head;
}

/** Label of the "Stop all" button. */
export const stopAllLabel = (rows: readonly ProcRow[]): string => MACHINE_SAY().stopAll(rows.length, fmtMb(totalMb(rows)));

/** Confirm text for stopping every leftover. */
export const stopAllText = (rows: readonly ProcRow[]): string => {
  const t = MACHINE_SAY();
  return `${t.stopAllAsk(rows.length, fmtMb(totalMb(rows)))} ${t.killTail}${rows.some((p) => p.cls === "claude-detached") ? ` ${t.detached}` : ""}`;
};

/** One-line outcome of a kill batch: stopped, already gone and refused are counted apart; `ok` is false when any pid was refused. */
export function killSummary(results: readonly KillResult[]): { ok: boolean; text: string } {
  const refused = results.filter((r) => r.outcome === "refused");
  const gone = results.filter((r) => r.outcome === "gone").length;
  const t = MACHINE_SAY();
  const parts = [t.stopped(results.length - refused.length - gone)];
  if (gone) parts.push(t.gone(gone));
  if (refused.length) parts.push(t.refused(refused.map((r) => `pid ${r.pid} (${r.message})`).join("; ")));
  return { ok: refused.length === 0, text: parts.join(" ") };
}

const reasons = (skipped: readonly { count: number; reason: string }[]) => skipped.map((s) => `${s.count} ${s.reason}`).join("; ");

/** What a cleanup run reports: how much moved, what was skipped, whether it stopped early, and when space is freed. */
export const cleanupSummary = (r: CleanupResult): string => {
  const t = MACHINE_SAY();
  return `${t.cleaned(r.moved, fmtBytes(r.bytes))} ${t.trashNote}${r.skipped.length ? t.skipped(reasons(r.skipped)) : ""}${r.partialReason ? t.partialRun(r.partialReason) : ""}`;
};

/** Restored vs kept; when something stayed behind, says why with the server's reasons (e.g. "path taken"). */
export function restoreSummary(r: RestoreResult): string {
  const { restored, kept, skipped } = r;
  const t = MACHINE_SAY();
  if (restored === 0 && kept === 0) return t.nothingToRestore;
  if (kept === 0) return t.restored(t.itemCount(restored));
  const why = t.keptWhy(reasons(skipped));
  return restored === 0 ? t.nothingRestored(t.itemCount(kept), why) : t.restoredKept(t.itemCount(restored), t.itemCount(kept), why);
}

/** Readable text for a failed machine write (the server's message, or the thrown one). */
export const machineError = (err: unknown): string => (err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err));

/** "Older than" choices; `r` means Claude Code's own cleanupPeriodDays (the server default). */
export const OLDER_THAN = ["7", "14", "30", "90", "r"] as const;
export const olderLabel = (v: (typeof OLDER_THAN)[number]): string => (v === "r" ? MACHINE_SAY().ccPeriod : MACHINE_SAY().days(Number(v)));

/** Preview request body: `r` omits `olderThanDays` so the server uses R. */
export const previewBody = (item: CleanupId, older: string) => (older === "r" ? { item } : { item, olderThanDays: Number(older) });

export const previewCleanup = (item: CleanupId, older: string) => sendJson<CleanupPreview>("POST", `${BASE}/cleanup/preview`, previewBody(item, older), ANY);
export const runCleanup = (planId: string) => sendJson<CleanupResult>("POST", `${BASE}/cleanup/run`, { planId, confirm: true }, ANY);
export const startScan = () => sendJson<UsageView>("POST", `${BASE}/scan`, {}, ANY);
export const restoreBatch = (batch: string) => sendJson<RestoreResult>("POST", `${BASE}/trash/restore`, { batch }, ANY);
export const emptyTrash = (batch: string) => sendJson<TrashView>("DELETE", `${BASE}/trash`, { batch, confirm: true }, ANY);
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
