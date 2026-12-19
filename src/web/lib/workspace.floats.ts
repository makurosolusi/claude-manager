// The Workspace's floating panels beside Notes (Reminders, Jobs): which one is open, their shortcuts, and the trigger badges.
// Pure, so it is tested without a browser.
import type { JobRun, JobView } from "./jobs.client.ts";
import type { Reminder } from "./reminders.client.ts";
import { NEXT_SESSION } from "../../reminders/reminder.types.ts";

export type FloatName = "notes" | "reminders" | "jobs";
/** Window event: panel `detail.name` opened or closed; on an open the others close, since they share one place on screen (and one dock). */
export const FLOAT_STATE_EVENT = "cm:float-state";
/** Window event: toggle the panel `detail.name` (the phone menu sends it). */
export const FLOAT_TOGGLE_EVENT = "cm:float-toggle";
export interface FloatDetail { name: FloatName }
export interface FloatState extends FloatDetail { open: boolean }

/** The badges are read again this often while the Workspace is open. */
export const BADGE_POLL_MS = 30_000;
/** localStorage keys of "when the owner last looked at" each panel. */
export const SEEN_KEY: Record<"notes" | "jobs", string> = { notes: "cm-seen-notes", jobs: "cm-seen-jobs" };

/** Alt+Shift+<letter> (⌥⇧ on a Mac), read from the physical key like the Notes shortcut. */
export const isAltShift = (e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, letter: string): boolean =>
  e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && (e.code === `Key${letter.toUpperCase()}` || (!e.code && e.key.toLowerCase() === letter.toLowerCase()));
export const altShiftLabel = (letter: string, mac: boolean): string => (mac ? `⌥⇧${letter}` : `Alt+Shift+${letter}`);

/** "99+" past 99. */
export const badgeText = (n: number): string => (n > 99 ? "99+" : String(n));

/** When the owner last looked at a panel (ms); on first use it starts now, so old items are not all "new". */
export function readSeen(key: string, now: number, store?: Pick<Storage, "getItem" | "setItem">): number {
  try {
    const s = store ?? localStorage;
    const v = Number(s.getItem(key));
    if (Number.isFinite(v) && v > 0) return v;
    s.setItem(key, String(now));
  } catch { /* storage blocked: nothing counts as new this page view */ }
  return now;
}
export function markSeen(key: string, now: number, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(key, String(now)); } catch { /* storage blocked: the badge comes back on reload */ }
}

/** Notes badge: notes changed after the owner last opened Notes. */
export const changedSince = (items: readonly { updated: string }[], seen: number): number => items.filter((n) => Date.parse(n.updated) > seen).length;

/** Reminders panel order: open and snoozed only, the due ones first (oldest first), then upcoming by time, next-session last. */
export function remindersInOrder(rows: readonly Reminder[], now: number): { due: Reminder[]; upcoming: Reminder[] } {
  const live = rows.filter((r) => r.status === "open" || r.status === "snoozed");
  const time = (r: Reminder) => (r.due === NEXT_SESSION ? Infinity : Date.parse(r.due));
  const sorted = [...live].sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
  return { due: sorted.filter((r) => time(r) <= now), upcoming: sorted.filter((r) => time(r) > now) };
}

/** Jobs panel rows: active and paused jobs, active first, then by next run. */
export function jobsInOrder(rows: readonly JobView[]): JobView[] {
  const next = (j: JobView) => (j.nextDueAt ? Date.parse(j.nextDueAt) : Infinity);
  return rows.filter((j) => j.status === "active" || j.status === "paused")
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "active" ? -1 : 1) || next(a) - next(b) || a.id.localeCompare(b.id));
}

const FAILED: ReadonlySet<JobRun["status"]> = new Set(["failed", "timeout"]);
/** Jobs badge: how many jobs have a run going now, and whether a run failed after the owner last opened Jobs. */
export function jobsBadge(lastRuns: readonly (JobRun | undefined)[], seen: number): { running: number; failed: boolean } {
  const runs = lastRuns.filter((r): r is JobRun => !!r);
  return {
    running: runs.filter((r) => r.status === "running").length,
    failed: runs.some((r) => FAILED.has(r.status) && Date.parse(r.endedAt ?? r.startedAt) > seen),
  };
}
