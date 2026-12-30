// The Workspace's floating panels beside Notes (Reminders, Jobs): which one is open, their shortcuts, and the trigger badges.
// Pure, so it is tested without a browser.
import type { JobRun, JobView } from "./jobs.client.ts";
import type { Reminder } from "./reminders.client.ts";
import { NEXT_SESSION } from "../../reminders/reminder.types.ts";
import { words } from "../../lang/lang.ts";
import { formatChord } from "../../shortcuts/shortcuts.chord.ts";
import { fmtInt } from "./format.ts";
import { DEFAULTS, hears, keyLabel, type ActionId } from "./shortcuts.keys.ts";

export type FloatName = "chat" | "notes" | "reminders" | "jobs";
/** Window event: panel `detail.name` opened or closed; on an open the others close, since they share one place on screen (and one dock). */
export const FLOAT_STATE_EVENT = "cm:float-state";
/** Window event: toggle the panel `detail.name` (the phone menu sends it). */
export const FLOAT_TOGGLE_EVENT = "cm:float-toggle";
/** Window event: panel `detail.name` was put away because another one opened in its place; the new one says so. */
export const FLOAT_AWAY_EVENT = "cm:float-away";
export interface FloatDetail { name: FloatName }
export interface FloatState extends FloatDetail { open: boolean }
const SAY = words(
  {
    chat: "Messages", notes: "Notes", reminders: "Reminders", jobs: "Schedule", putAway: (name: string) => `${name} is put away. Nothing is lost.`,
    unread: (n: number) => (n > 0 ? `${n} unread` : "nothing new"), changed: (n: number) => (n > 0 ? `${n} new or changed` : "nothing new"),
    open: (open: number, due: number) => `${open > 0 ? `${open} open` : "none open"}${due > 0 ? `, ${due} due` : ""}`,
    running: (n: number, failed: boolean) => `${n > 0 ? `${n} running` : "none running"}${failed ? ", last run failed" : ""}`,
  },
  {
    chat: "Messages", notes: "Notes", reminders: "Reminders", jobs: "Schedule", putAway: (name) => `${name} disimpan dulu. Tidak ada yang hilang.`,
    unread: (n) => (n > 0 ? `${fmtInt(n)} belum dibaca` : "tidak ada yang baru"), changed: (n) => (n > 0 ? `${fmtInt(n)} baru atau berubah` : "tidak ada yang baru"),
    open: (open, due) => `${open > 0 ? `${fmtInt(open)} terbuka` : "tidak ada yang terbuka"}${due > 0 ? `, ${fmtInt(due)} jatuh tempo` : ""}`,
    running: (n, failed) => `${n > 0 ? `${fmtInt(n)} berjalan` : "tidak ada yang berjalan"}${failed ? ", yang terakhir gagal" : ""}`,
  },
);

/** Each panel's name, as its header writes it, in the language of the page at the time it is read. */
export const FLOAT_LABEL: Readonly<Record<FloatName, string>> = {
  get chat() { return SAY().chat; }, get notes() { return SAY().notes; }, get reminders() { return SAY().reminders; }, get jobs() { return SAY().jobs; },
};
/** Said in the new panel. */
export const putAwayText = (name: FloatName): string => SAY().putAway(FLOAT_LABEL[name]);

/** The badges are read again this often while the Workspace is open. */
export const BADGE_POLL_MS = 30_000;
/** localStorage keys of "when the owner last looked at" each panel. */
export const SEEN_KEY: Record<"notes" | "jobs", string> = { notes: "cm-seen-notes", jobs: "cm-seen-jobs" };

/** The action whose default key is Alt+Shift+<letter>. */
const byLetter = (letter: string): ActionId | undefined =>
  (Object.keys(DEFAULTS) as ActionId[]).find((id) => formatChord(DEFAULTS[id]) === `Alt+Shift+Key${letter.toUpperCase()}`);
/** The key of the action that has Alt+Shift+<letter> (⌥⇧ on a Mac) by default: the user's own key when he chose one. */
export const isAltShift = (e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">, letter: string): boolean => {
  const id = byLetter(letter);
  return !!id && hears(id, e);
};
export const altShiftLabel = (letter: string, mac: boolean): string => {
  const id = byLetter(letter);
  return id ? keyLabel(id, mac) : "";
};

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
/** Reminders: the due ones in amber; with none due, every open one. */
export const remindersMark = (r: { open: number; due: number }): BadgeMark =>
  r.due > 0 ? { text: badgeText(r.due), tone: "warning" } : r.open > 0 ? { text: badgeText(r.open), tone: "neutral" } : null;
/** Jobs: the running ones; with none running, a red "!" only when a run failed. */
export const jobsMark = (j: { running: number; failed: boolean }): BadgeMark =>
  j.running > 0 ? { text: badgeText(j.running), tone: "neutral" } : j.failed ? { text: "!", tone: "danger" } : null;

/** The triggers' names and tooltips: the totals in words. */
export const chatWords = (unread: number): string => `${FLOAT_LABEL.chat}: ${SAY().unread(unread)}`;
export const notesWords = (changed: number): string => `${FLOAT_LABEL.notes}: ${SAY().changed(changed)}`;
export const remindersWords = (r: { open: number; due: number }): string => `${FLOAT_LABEL.reminders}: ${SAY().open(r.open, r.due)}`;
export const jobsWords = (j: { running: number; failed: boolean }): string => `${FLOAT_LABEL.jobs}: ${SAY().running(j.running, j.failed)}`;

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
