import { NEXT_SESSION, type HistoryLine } from "../../reminders/reminder.types.ts";
import { DUE_PRESETS, snoozePresets, type TimePreset } from "./reminder.form.model.ts";
import { words } from "../../lang/lang.ts";

// What the Reminders panel shows besides the open list: today's fired and done reminders, a live countdown, and the
// quick-time chips of the add form. Pure, so it is tested without a browser; days are read in the browser's timezone.

/** History lines the panel asks for: "Earlier today" is a short look back, not the full history. */
export const RECENT_LIMIT = 20;

/**
 * One reminder that came due or was done today. There is no "sent to Telegram" flag: history lines do not record it (the
 * sent set lives only on the server, telegram.reminded.ts), so the panel does not guess one.
 */
export interface RecentLine { id: string; text: string; kind: "due" | "done"; at: string }

const midnight = (now: number) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

/** Today's `due` and `done` history lines (newest first), one per reminder: its latest state. */
export function todayLines(history: readonly HistoryLine[], now: number): RecentLine[] {
  const from = midnight(now);
  const by = new Map<string, RecentLine>();
  const today = history.filter((h) => (h.op === "due" || h.op === "done") && Date.parse(h.at) >= from && Date.parse(h.at) <= now)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const h of today) {
    if (by.has(h.id)) continue;
    const r = h.after ?? h.before;
    by.set(h.id, { id: h.id, text: r?.text ?? h.id, kind: h.op === "done" ? "done" : "due", at: h.at });
  }
  return [...by.values()];
}

const pad = (n: number) => String(n).padStart(2, "0");
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** Countdowns show only within this window; further out the due chip's day and time read better. */
export const COUNTDOWN_WINDOW_MS = 24 * HOUR;
/** Under this, the countdown shows seconds (and ticks every second). */
export const COUNTDOWN_SECONDS_MS = HOUR;

const SAY = words(
  { seconds: (s: number) => `in ${s}s`, minutes: (m: number, s: string) => `in ${m}m ${s}s`, hours: (h: number, m: string) => `in ${h}h ${m}m`, oneHour: "In 1 hour", tonight: "Tonight" },
  { seconds: (s) => `${s} dtk lagi`, minutes: (m, s) => `${m} mnt ${s} dtk lagi`, hours: (h, m) => `${h} jam ${m} mnt lagi`, oneHour: "1 jam lagi", tonight: "Malam ini" },
);

/** "in 45s", "in 12m 05s", "in 3h 07m" for a due within a day; null for next session, past or further out. */
export function countdown(due: string, now: number): string | null {
  if (due === NEXT_SESSION) return null;
  const ms = Date.parse(due) - now;
  if (!(ms > 0) || ms >= COUNTDOWN_WINDOW_MS) return null;
  const s = Math.ceil(ms / SECOND);
  if (s < 60) return SAY().seconds(s);
  if (ms < COUNTDOWN_SECONDS_MS) return SAY().minutes(Math.floor(s / 60), pad(s % 60));
  const m = Math.floor(ms / MINUTE);
  return SAY().hours(Math.floor(m / 60), pad(m % 60));
}

/** The add form's time chips: in 1 hour, tonight (while the evening is ahead), tomorrow 9:00; each a phrase parseDue reads. */
export function quickTimes(now: Date = new Date()): TimePreset[] {
  const snooze = snoozePresets(now).filter((p) => p.id === "hour" || p.id === "evening");
  const tomorrow = DUE_PRESETS.find((p) => p.id === "tomorrow")!;
  return [...snooze.map((p) => ({ id: p.id, phrase: p.phrase, label: p.id === "hour" ? SAY().oneHour : SAY().tonight })), tomorrow];
}
