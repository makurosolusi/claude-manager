import { parseDue } from "../../reminders/reminder.time.ts";
import { NEXT_SESSION, REMINDER_TEXT_MAX } from "../../reminders/reminder.types.ts";
import type { Reminder } from "./reminders.client.ts";
import { fmtInt } from "./format.ts";
import { words } from "../../lang/lang.ts";

// The reminder sheet's model and the time presets shared by the sheet, the snooze menu and the due-now banner. Every preset
// is a phrase the server's own parser reads (parseDue), resolved here in the browser's timezone.

export interface TimePreset { id: string; label: string; phrase: string }

const SAY = words(
  {
    later: "Later today", tomorrow: "Tomorrow 9:00", week: "Next week", next: "Next session", morning: "Tomorrow morning", hour: "1 hour", evening: "This evening",
    noText: "Write what to be reminded of.", long: (max: number, now: number) => `Keep it under ${max} characters (now ${now}).`,
    noTime: "Pick a date and time, or choose a preset.", past: "That time has passed. Pick a time ahead.", noProject: "Pick a project, or choose Global.",
    examples: ["Call the bank tomorrow 9am", "Take the food out of the oven in 2h", "Pay the electricity bill next mon", "Ask about the budget next session"],
  },
  {
    later: "Nanti hari ini", tomorrow: "Besok 09:00", week: "Minggu depan", next: "Sesi berikutnya", morning: "Besok pagi", hour: "1 jam", evening: "Malam ini",
    noText: "Tulis apa yang perlu diingatkan.", long: (max, now) => `Maksimal ${fmtInt(max)} karakter (sekarang ${fmtInt(now)}).`,
    noTime: "Pilih tanggal dan waktu, atau pakai preset.", past: "Waktu itu sudah lewat. Pilih waktu yang akan datang.", noProject: "Pilih proyek, atau pilih Global.",
    // Each ends in a time parseDue reads (DUE_FORMS in reminders/reminder.time.ts).
    examples: ["Telepon bank besok jam 9", "Keluarkan makanan dari oven 2 jam lagi", "Bayar listrik senin depan", "Tanyakan anggaran sesi depan"],
  },
);

type TextKey = "later" | "tomorrow" | "week" | "next" | "morning" | "hour" | "evening";
/** A preset whose label is in the language of the page when it is read. */
const preset = (id: string, key: TextKey, phrase: string): TimePreset => ({ id, get label() { return SAY()[key]; }, phrase });

/** Due presets of the sheet; "pick" (a date and time field) is the last choice and has no phrase. */
export const DUE_PRESETS: TimePreset[] = [preset("later", "later", "in 3h"), preset("tomorrow", "tomorrow", "tomorrow 9:00"), preset("week", "week", "next week"), preset("next", "next", NEXT_SESSION)];
export const PICK = "pick";

/** The main snooze choice, and where "Move all to tomorrow" puts them. */
export const TOMORROW_MORNING: TimePreset = preset("tomorrow", "morning", "tomorrow 9:00");
export const ONE_HOUR: TimePreset = preset("hour", "hour", "in 1h");

/** Snooze choices, the main one first: "This evening" only while the evening is still ahead. */
export function snoozePresets(now: Date = new Date()): TimePreset[] {
  return [
    TOMORROW_MORNING, ONE_HOUR,
    ...(now.getHours() < 17 ? [preset("evening", "evening", "tonight")] : []),
    preset("week", "week", "next week"),
  ];
}

/** The due a preset means right now: an ISO time or "next-session". */
export const presetDue = (p: TimePreset, now: Date = new Date()): string => parseDue(p.phrase, now);

const pad = (n: number) => String(n).padStart(2, "0");
/** ISO time to the `YYYY-MM-DDTHH:mm` a datetime-local input holds (local time); "" for next session or garbage. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** A datetime-local value to an ISO time; null when it is empty or invalid. */
export const fromLocalInput = (v: string): string | null => (v && !Number.isNaN(new Date(v).getTime()) ? new Date(v).toISOString() : null);

/** What the sheet holds: the text, a preset id or "pick" with its local date-time, and the scope. */
export interface ReminderDraft { text: string; when: string; pick: string; global: boolean; project: string; telegram: boolean }
export type DraftErrors = Partial<Record<"text" | "when" | "project", string>>;

/** A new draft (optionally prefilled), or one from an existing reminder: its own time as "pick" unless it is next session. */
export function draftOf(r?: Pick<Reminder, "text" | "due" | "scope" | "project">, initial: Partial<ReminderDraft> = {}): ReminderDraft {
  if (!r) return { text: "", when: "tomorrow", pick: "", global: true, project: "", telegram: true, ...initial };
  const next = r.due === NEXT_SESSION;
  return { text: r.text, when: next ? "next" : PICK, pick: next ? "" : toLocalInput(r.due), global: r.scope === "global", project: r.project ?? "", telegram: true };
}

/** The due a draft sends, or null when "pick" has no valid time. */
export function draftDue(d: ReminderDraft, now: Date = new Date()): string | null {
  if (d.when === PICK) return fromLocalInput(d.pick);
  const p = DUE_PRESETS.find((x) => x.id === d.when);
  return p ? presetDue(p, now) : null;
}

/** Per-field problems; empty when the draft can be sent. `editing` lets an edit keep its own time even when it has passed. */
export function draftErrors(d: ReminderDraft, now: Date = new Date(), editing?: Pick<Reminder, "due">): DraftErrors {
  const e: DraftErrors = {};
  const text = d.text.trim();
  if (!text) e.text = SAY().noText;
  else if (text.length > REMINDER_TEXT_MAX) e.text = SAY().long(REMINDER_TEXT_MAX, text.length);
  const due = draftDue(d, now);
  if (!due) e.when = SAY().noTime;
  // A picked time that has passed would fire at once; an edit may keep its own (overdue) time.
  else if (d.when === PICK && Date.parse(due) <= now.getTime() && !(editing && toLocalInput(editing.due) === d.pick)) e.when = SAY().past;
  if (!d.global && !d.project) e.project = SAY().noProject;
  return e;
}

/** The POST/PATCH body of a draft; an edit sends `at` only when the time changed, so a plain text edit keeps it as it is. */
export function draftBody(d: ReminderDraft, editing?: Pick<Reminder, "due" | "scope" | "project">, now: Date = new Date()): Record<string, unknown> {
  const at = draftDue(d, now)!;
  const scope = d.global ? { global: true } : { project: d.project };
  if (!editing) return { text: d.text.trim(), ...(at === NEXT_SESSION ? { nextSession: true } : { at }), ...scope, ...(d.telegram ? {} : { telegram: false }) };
  const sameTime = at === editing.due || Date.parse(at) === Date.parse(editing.due) || (d.when === PICK && toLocalInput(editing.due) === d.pick);
  const sameScope = d.global ? editing.scope === "global" : editing.project === d.project;
  return { text: d.text.trim(), ...(sameTime ? {} : { at }), ...(sameScope ? {} : scope) };
}

/** The POST body of a quick add: the page's project filter (as the API showed it, so a privacy-mode name the API resolves), else Global. */
export const quickBody = (text: string, due: string, project?: string, telegram = true): Record<string, unknown> =>
  ({ text, ...(due === NEXT_SESSION ? { nextSession: true } : { at: due }), ...(project ? { project } : { global: true }), ...(telegram ? {} : { telegram: false }) });

/** Quick-add examples for the empty state; each one reads as a task plus a time. */
export const QUICK_EXAMPLES_EN: readonly string[] = SAY("en").examples;
export const QUICK_EXAMPLES: readonly string[] = Object.defineProperties(new Array<string>(4), Object.fromEntries([0, 1, 2, 3].map((i) => [i, { enumerable: true, get: () => SAY().examples[i] }])));
