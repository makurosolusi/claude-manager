import { NEXT_SESSION, type HistoryLine, type Reminder } from "../../reminders/reminder.types.ts";
import { getJson, useApi } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { fmtProject, fmtRelative, fmtTime } from "./format.ts";

export const REMINDERS_PATH = "/api/reminders";
export const REMINDER_HISTORY_PATH = "/api/reminders/history";
export type { HistoryLine, Reminder };
export interface ReminderList { items: Reminder[]; next?: number; /** Open reminders whose time has come. */ due: number; counts: Record<ReminderFilter, number> }
export interface ReminderHistory { items: HistoryLine[]; next?: number }
export type ReminderFilter = "open" | "done" | "all";
export const REMINDER_FILTERS: readonly ReminderFilter[] = ["open", "done", "all"];
/** The filter in the URL; unknown or missing = open. */
export const reminderFilter = (v: string | null): ReminderFilter => REMINDER_FILTERS.find((f) => f === v) ?? "open";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MORNING_HOUR = 9;

export const fetchReminders = (status: ReminderFilter, before?: number) => getJson<ReminderList>(REMINDERS_PATH, { status, before });
export const fetchReminderHistory = (id: string, before?: number) => getJson<ReminderHistory>(REMINDER_HISTORY_PATH, { id, before });

/** One write to /api/reminders; the store has no etag, so If-Match is the wildcard the header check needs. */
export const writeReminder = (method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => sendJson<{ reminder: Reminder }>(method, path, body, "*");

/** Number of open reminders whose time has come (the nav badge); 0 while loading or on an error. */
export const useDueCount = (tick: number): number => useApi<ReminderList>(REMINDERS_PATH, { limit: 1 }, tick).data?.due ?? 0;

/** Open or snoozed: still waiting to be done. */
export const isLive = (r: Pick<Reminder, "status">) => r.status === "open" || r.status === "snoozed";
/** True when a live reminder's time has come; a next-session one waits for a session, not a clock. */
export const isDueNow = (r: Reminder, now: number) => isLive(r) && r.due !== NEXT_SESSION && Date.parse(r.due) <= now;

/** "in 5m", "in 3h", "in 2d" for the future, "5m ago" for the past, "Next session" for a session-bound one. */
export function fmtDue(due: string, now: number): string {
  if (due === NEXT_SESSION) return "Next session";
  const ahead = Date.parse(due) - now;
  if (Number.isNaN(ahead)) return "—";
  if (ahead <= 0) return fmtRelative(due, now);
  return ahead < HOUR ? `in ${Math.max(1, Math.floor(ahead / MIN))}m` : ahead < DAY ? `in ${Math.floor(ahead / HOUR)}h` : `in ${Math.floor(ahead / DAY)}d`;
}
/** The exact time for a tooltip. */
export const fmtDueExact = (due: string) => (due === NEXT_SESSION ? "At the start of your next session" : fmtTime(due));

const pad = (n: number) => String(n).padStart(2, "0");
/** ISO time to the `YYYY-MM-DDTHH:mm` a datetime-local input holds (local time); "" for next session or garbage. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** A datetime-local value to an ISO time; null when it is empty or invalid. */
export const fromLocalInput = (v: string): string | null => (Number.isNaN(new Date(v).getTime()) ? null : new Date(v).toISOString());

export interface QuickPick { label: string; /** The due value to send: an ISO time or "next-session". */ due: string }
/** The three one-tap times of the dialog. */
export function quickPicks(now: Date = new Date()): QuickPick[] {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, MORNING_HOUR, 0, 0, 0);
  return [
    { label: "In 1 hour", due: new Date(now.getTime() + HOUR).toISOString() },
    { label: "Tomorrow 9am", due: tomorrow.toISOString() },
    { label: "Next session", due: NEXT_SESSION },
  ];
}

/** "Owner", "Manager 1a2b3c4d" or "System" for a history line. */
export function whoLabel(by: string): string {
  if (by === "owner") return "Owner";
  return by.startsWith("manager:") ? `Manager ${by.slice("manager:".length, "manager:".length + 8)}` : "System";
}
export const scopeLabel = (r: Pick<Reminder, "scope" | "project">) => (r.scope === "global" ? "Global" : fmtProject(r.project));

const OP_TITLE: Record<HistoryLine["op"], string> = { add: "Added", edit: "Edited", snooze: "Snoozed", done: "Marked done", rm: "Deleted", due: "Came due" };
/** One history line in words: a title and the changed fields as "before → after" (only "after" for an add). */
export function describeChange(h: HistoryLine): { title: string; changes: string[] } {
  const { before: b, after: a } = h;
  const fields: [string, (r: Reminder) => string][] = [
    ["Text", (r) => `"${r.text}"`], ["Time", (r) => fmtDueExact(r.due)], ["Scope", scopeLabel], ["Status", (r) => r.status],
  ];
  const changes = !a ? [] : fields.flatMap(([name, of]) => {
    if (!b) return name === "Status" ? [] : [`${name}: ${of(a)}`];
    return of(b) === of(a) ? [] : [`${name}: ${of(b)} → ${of(a)}`];
  });
  return { title: OP_TITLE[h.op] ?? h.op, changes };
}
