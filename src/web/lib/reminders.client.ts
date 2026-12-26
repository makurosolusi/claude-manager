import { NEXT_SESSION, type HistoryLine, type Reminder } from "../../reminders/reminder.types.ts";
import { getJson, useApi } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { fmtProject, fmtTime } from "./format.ts";
import { words } from "../../lang/lang.ts";
import { managerName, type ManagerLabel } from "./plain.names.ts";

export const REMINDERS_PATH = "/api/reminders";
export const REMINDER_HISTORY_PATH = "/api/reminders/history";
export type { HistoryLine, Reminder };
export interface ReminderList { items: Reminder[]; next?: number; /** Open reminders whose time has come. */ due: number; counts: Record<ReminderFilter, number> }
export interface ReminderHistory { items: HistoryLine[]; next?: number }
export type ReminderFilter = "open" | "done" | "all";

export const fetchReminders = (status: ReminderFilter, before?: number) => getJson<ReminderList>(REMINDERS_PATH, { status, before });

/** One write to /api/reminders; the store has no etag, so If-Match is the wildcard the header check needs. */
export const writeReminder = (method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) => sendJson<{ reminder: Reminder }>(method, path, body, "*");

/** Number of open reminders whose time has come (the nav badge); 0 while loading or on an error. */
export const useDueCount = (tick: number): number => useApi<ReminderList>(REMINDERS_PATH, { limit: 1 }, tick).data?.due ?? 0;

/** Open or snoozed: still waiting to be done. */
export const isLive = (r: Pick<Reminder, "status">) => r.status === "open" || r.status === "snoozed";
/** True when a live reminder's time has come; a next-session one waits for a session, not a clock. */
export const isDueNow = (r: Reminder, now: number) => isLive(r) && r.due !== NEXT_SESSION && Date.parse(r.due) <= now;

const SAY = words(
  {
    atNext: "At the start of your next session", owner: "Owner", system: "System", global: "Global", byYou: "by you", by: (who: string) => `by ${who}`,
    op: { add: "Added", edit: "Edited", snooze: "Snoozed", done: "Marked done", rm: "Deleted", due: "Came due" } satisfies Record<HistoryLine["op"], string>,
    text: "Text", time: "Time", scope: "Scope", status: "Status",
  },
  {
    atNext: "Saat sesi Anda berikutnya dimulai", owner: "Pemilik", system: "Sistem", global: "Global", byYou: "oleh Anda", by: (who) => `oleh ${who}`,
    op: { add: "Ditambahkan", edit: "Diubah", snooze: "Ditunda", done: "Ditandai selesai", rm: "Dihapus", due: "Jatuh tempo" },
    text: "Teks", time: "Waktu", scope: "Cakupan", status: "Status",
  },
);

/** The exact time for a tooltip. */
export const fmtDueExact = (due: string) => (due === NEXT_SESSION ? SAY().atNext : fmtTime(due));

/** "Owner", the manager's name or "System" for a history line. */
export function whoLabel(by: string, manager: ManagerLabel = managerName): string {
  if (by === "owner") return SAY().owner;
  return by.startsWith("manager:") ? manager(by.slice("manager:".length)) : SAY().system;
}
/** Who made a change, said to the owner: "by you", not "by Owner". */
export const byLine = (by: string, manager: ManagerLabel = managerName): string => (by === "owner" ? SAY().byYou : SAY().by(whoLabel(by, manager)));
export const scopeLabel = (r: Pick<Reminder, "scope" | "project">) => (r.scope === "global" ? SAY().global : fmtProject(r.project));

/** One history line in words: a title and the changed fields as "before → after" (only "after" for an add). */
export function describeChange(h: HistoryLine): { title: string; changes: string[] } {
  const { before: b, after: a } = h;
  const t = SAY();
  const fields: [string, (r: Reminder) => string][] = [
    [t.text, (r) => `"${r.text}"`], [t.time, (r) => fmtDueExact(r.due)], [t.scope, scopeLabel], [t.status, (r) => r.status],
  ];
  const changes = !a ? [] : fields.flatMap(([name, of]) => {
    if (!b) return name === t.status ? [] : [`${name}: ${of(a)}`];
    return of(b) === of(a) ? [] : [`${name}: ${of(b)} → ${of(a)}`];
  });
  return { title: t.op[h.op] ?? h.op, changes };
}
