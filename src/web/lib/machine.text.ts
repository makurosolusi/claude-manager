// The Machine page's sentences. Apart from machine.ts, which the opening page imports, so that page does not carry their words.
import { KILLABLE, type CleanupResult, type KillResult, type ProcRow, type RestoreResult } from "../../server/machine.types.ts";
import { fmtDuration } from "./format.ts";
import { MACHINE_SAY, reasonText } from "./machine.words.ts";
import { fmtBytes, fmtMb, OLDER_THAN } from "./machine.ts";

const MS_PER_SEC = 1000;

/** A failed refresh stays silent until the last good read is this old. */
export const STALE_AFTER_MS = 2 * 60_000;

/** What to say instead of a verdict when a failing read's data is too old to judge; null while it is still good. */
export function staleLine(reads: readonly { error?: unknown; okAt?: number }[], now: number): string | null {
  const last = reads.flatMap((r) => (r.error && r.okAt !== undefined ? [r.okAt] : []));
  const age = last.length ? now - Math.min(...last) : 0;
  return age > STALE_AFTER_MS ? MACHINE_SAY().stale(Math.floor(age / 60_000)) : null;
}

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
  const why = t.keptWhy(reasons(skipped));
  const said = kept === 0 ? t.restored(t.itemCount(restored)) : restored === 0 ? t.nothingRestored(t.itemCount(kept), why) : t.restoredKept(t.itemCount(restored), t.itemCount(kept), why);
  return [said, ...(r.renamed ?? []).map((n) => t.renamed(n.from, n.to))].join(" ");
}

export const olderLabel = (v: (typeof OLDER_THAN)[number]): string => (v === "r" ? MACHINE_SAY().ccPeriod : MACHINE_SAY().days(Number(v)));
