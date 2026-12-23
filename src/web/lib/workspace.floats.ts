// The Workspace's floating panels beside Notes (Reminders, Jobs): which one is open, their shortcuts, and the trigger badges.
// Pure, so it is tested without a browser.
import type { JobRun, JobView } from "./jobs.client.ts";
import type { Reminder } from "./reminders.client.ts";
import { NEXT_SESSION } from "../../reminders/reminder.types.ts";

export type FloatName = "chat" | "notes" | "reminders" | "jobs";
/** Window event: panel `detail.name` opened or closed; on an open the others close, since they share one place on screen (and one dock). */
export const FLOAT_STATE_EVENT = "cm:float-state";
/** Window event: toggle the panel `detail.name` (the phone menu sends it). */
export const FLOAT_TOGGLE_EVENT = "cm:float-toggle";
/** Window event: panel `detail.name` was put away because another one opened in its place; the new one says so. */
export const FLOAT_AWAY_EVENT = "cm:float-away";
export interface FloatDetail { name: FloatName }
export interface FloatState extends FloatDetail { open: boolean }
/** Each panel's name, as its header writes it. */
export const FLOAT_LABEL: Record<FloatName, string> = { chat: "Messages", notes: "Notes", reminders: "Reminders", jobs: "Schedule" };
/** Said in the new panel. */
export const putAwayText = (name: FloatName): string => `${FLOAT_LABEL[name]} is put away. Nothing is lost.`;

/** The badges are read again this often while the Workspace is open. */
export const BADGE_POLL_MS = 30_000;
/** localStorage keys of "when the owner last looked at" each panel. */
export const SEEN_KEY: Record<"notes" | "jobs", string> = { notes: "cm-seen-notes", jobs: "cm-seen-jobs" };

/** Alt+Shift+<letter> (⌥⇧ on a Mac), read from the physical key like the Notes shortcut. */
export const isAltShift = (e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, letter: string): boolean =>
  e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && (e.code === `Key${letter.toUpperCase()}` || (!e.code && e.key.toLowerCase() === letter.toLowerCase()));
export const altShiftLabel = (letter: string, mac: boolean): string => (mac ? `⌥⇧${letter}` : `Alt+Shift+${letter}`);

/** Highest count a header badge spells out; past it the badge reads "9+" so it stays one small pill. */
export const BADGE_CAP = 9;
/** "9+" past BADGE_CAP. */
export const badgeText = (n: number): string => (n > BADGE_CAP ? `${BADGE_CAP}+` : String(n));

/** What a header trigger's badge shows: a count (amber when something needs the owner), a red "!" for a failed run, or nothing. */
export type BadgeMark = { text: string; tone: "neutral" | "warning" | "danger" } | null;

/** Chat: unread messages of people, muted chats left out. */
export const chatMark = (unread: number): BadgeMark => (unread > 0 ? { text: badgeText(unread), tone: "neutral" } : null);
/** Notes: new or changed since last seen; nothing at 0 (there are many notes). */
export const notesMark = (changed: number): BadgeMark => (changed > 0 ? { text: badgeText(changed), tone: "neutral" } : null);
/** Reminders: every open one, amber when any is due. */
export const remindersMark = (r: { open: number; due: number }): BadgeMark => (r.open > 0 ? { text: badgeText(r.open), tone: r.due > 0 ? "warning" : "neutral" } : null);
/** Jobs: the running ones; with none running, a red "!" only when a run failed. */
export const jobsMark = (j: { running: number; failed: boolean }): BadgeMark =>
  j.running > 0 ? { text: badgeText(j.running), tone: "neutral" } : j.failed ? { text: "!", tone: "danger" } : null;

/** The triggers' names and tooltips: the totals in words. */
export const chatWords = (unread: number): string => `${FLOAT_LABEL.chat}: ${unread > 0 ? `${unread} unread` : "nothing new"}`;
export const notesWords = (changed: number): string => `Notes: ${changed > 0 ? `${changed} new or changed` : "nothing new"}`;
export const remindersWords = (r: { open: number; due: number }): string => `Reminders: ${r.open > 0 ? `${r.open} open` : "none open"}${r.due > 0 ? `, ${r.due} due` : ""}`;
export const jobsWords = (j: { running: number; failed: boolean }): string => `${FLOAT_LABEL.jobs}: ${j.running > 0 ? `${j.running} running` : "none running"}${j.failed ? ", last run failed" : ""}`;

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
/** Jobs badge: how many jobs have a run going now, and whether a run failed after the owner last opened Jobs. `waits`: "Needs you" still has a failed job; one he dismissed there is over here too. */
export function jobsBadge(lastRuns: readonly (JobRun | undefined)[], seen: number, waits = true): { running: number; failed: boolean } {
  const runs = lastRuns.filter((r): r is JobRun => !!r);
  return {
    running: runs.filter((r) => r.status === "running").length,
    failed: waits && runs.some((r) => FAILED.has(r.status) && Date.parse(r.endedAt ?? r.startedAt) > seen),
  };
}
