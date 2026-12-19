import { NEXT_SESSION, type HistoryLine } from "../../reminders/reminder.types.ts";
import { DUE_PRESETS, snoozePresets, type TimePreset } from "./reminder.form.model.ts";

// What the Reminders panel shows besides the open list: today's fired and done reminders, a live countdown, and the
// quick-time chips of the add form. Pure, so it is tested without a browser; days are read in the browser's timezone.

/** History lines the panel asks for: "Earlier today" is a short look back, not the full history. */
export const RECENT_LIMIT = 20;

/** One reminder that came due or was done today; `telegram` is true when it was due with Telegram on. */
export interface RecentLine { id: string; text: string; kind: "fired" | "done"; at: string; telegram: boolean }

const midnight = (now: number) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

/** Today's `due` and `done` history lines (newest first), one per reminder: its latest state, done winning over fired. */
export function todayLines(history: readonly HistoryLine[], now: number): RecentLine[] {
  const from = midnight(now);
  const by = new Map<string, RecentLine>();
  const today = history.filter((h) => (h.op === "due" || h.op === "done") && Date.parse(h.at) >= from && Date.parse(h.at) <= now)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const h of today) {
    const r = h.after ?? h.before;
    const sent = h.op === "due" && !!h.after && h.after.telegram !== false && !h.after.fromNextSession;
    const seen = by.get(h.id);
    if (seen) { if (sent) seen.telegram = true; continue; }
    by.set(h.id, { id: h.id, text: r?.text ?? h.id, kind: h.op === "done" ? "done" : "fired", at: h.at, telegram: sent });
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

/** "in 45s", "in 12m 05s", "in 3h 07m" for a due within a day; null for next session, past or further out. */
export function countdown(due: string, now: number): string | null {
  if (due === NEXT_SESSION) return null;
  const ms = Date.parse(due) - now;
  if (!(ms > 0) || ms >= COUNTDOWN_WINDOW_MS) return null;
  const s = Math.ceil(ms / SECOND);
  if (s < 60) return `in ${s}s`;
  if (ms < COUNTDOWN_SECONDS_MS) return `in ${Math.floor(s / 60)}m ${pad(s % 60)}s`;
  const m = Math.floor(ms / MINUTE);
  return `in ${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}

/** The add form's time chips: in 1 hour, tonight (while the evening is ahead), tomorrow 9:00; each a phrase parseDue reads. */
export function quickTimes(now: Date = new Date()): TimePreset[] {
  const snooze = snoozePresets(now).filter((p) => p.id === "hour" || p.id === "evening");
  const tomorrow = DUE_PRESETS.find((p) => p.id === "tomorrow")!;
  return [...snooze.map((p) => (p.id === "hour" ? { ...p, label: "In 1 hour" } : { ...p, label: "Tonight" })), tomorrow];
}
