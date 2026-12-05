import { NEXT_SESSION, type HistoryLine, type Reminder } from "../../reminders/reminder.types.ts";
import { getJson, useApi } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { fmtProject, fmtTime } from "./format.ts";

export const REMINDERS_PATH = "/api/reminders";
export const REMINDER_HISTORY_PATH = "/api/reminders/history";
export type { HistoryLine, Reminder };
export interface ReminderList { items: Reminder[]; next?: number; /** Open reminders whose time has come. */ due: number; counts: Record<ReminderFilter, number> }
export interface ReminderHistory { items: HistoryLine[]; next?: number }
export type ReminderFilter = "open" | "done" | "all";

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

/** The exact time for a tooltip. */
export const fmtDueExact = (due: string) => (due === NEXT_SESSION ? "At the start of your next session" : fmtTime(due));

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
