import { NEXT_SESSION } from "../../reminders/reminder.types.ts";
import type { Reminder } from "./reminders.client.ts";

// The Reminders list as the page shows it: time groups, the due chip, the author, and the filters kept in the URL. Pure, so
// it is tested without a browser; every date is read in the browser's local timezone.

export type GroupKey = "overdue" | "today" | "tomorrow" | "week" | "later" | "none" | "done";
export const GROUP_LABEL: Record<GroupKey, string> = {
  overdue: "Overdue", today: "Today", tomorrow: "Tomorrow", week: "This week", later: "Later", none: "No date", done: "Done",
};
const ORDER: GroupKey[] = ["overdue", "today", "tomorrow", "week", "later", "none", "done"];
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const dayStart = (t: Date, plus = 0) => new Date(t.getFullYear(), t.getMonth(), t.getDate() + plus).getTime();
/** Midnight that starts next week (weeks start on Monday). */
const nextWeek = (now: Date) => dayStart(now, ((8 - now.getDay()) % 7) || 7);

/** The time group of a reminder: done, next session ("No date"), past, or the day it falls on. */
export function groupOf(r: Pick<Reminder, "due" | "status">, now: number): GroupKey {
  if (r.status === "done") return "done";
  if (r.due === NEXT_SESSION) return "none";
  const t = Date.parse(r.due);
  const n = new Date(now);
  if (t <= now) return "overdue";
  if (t < dayStart(n, 1)) return "today";
  if (t < dayStart(n, 2)) return "tomorrow";
  return t < nextWeek(n) ? "week" : "later";
}

export interface Group { key: GroupKey; label: string; items: Reminder[] }

/** Non-empty groups in reading order; inside one, the soonest first (done: the latest finished first). */
export function groupReminders(rows: readonly Reminder[], now: number): Group[] {
  const by = new Map<GroupKey, Reminder[]>();
  for (const r of rows) by.set(groupOf(r, now), [...(by.get(groupOf(r, now)) ?? []), r]);
  const time = (r: Reminder) => (r.due === NEXT_SESSION ? Infinity : Date.parse(r.due));
  return ORDER.filter((k) => by.has(k)).map((k) => ({
    key: k, label: GROUP_LABEL[k],
    items: by.get(k)!.sort((a, b) => (k === "done" ? b.updatedAt.localeCompare(a.updatedAt) : time(a) - time(b) || a.id.localeCompare(b.id))),
  }));
}

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** "5m", "3h", "2d": how long ago, for the overdue chip. */
export const ago = (ms: number) => (ms < HOUR ? `${Math.max(1, Math.floor(ms / MIN))}m` : ms < DAY ? `${Math.floor(ms / HOUR)}h` : `${Math.floor(ms / DAY)}d`);

export type ChipTone = "danger" | "warning" | "neutral" | "info";
export interface DueChip { label: string; tone: ChipTone; /** The exact time, for the tooltip. */ exact: string }

/** "Overdue · 3d" (red), "Today 09:00" (amber), "Tomorrow 09:00", "Tue 09:00", "Dec 24 09:00", "Next session". */
export function dueChip(r: Pick<Reminder, "due" | "status">, now: number): DueChip {
  if (r.due === NEXT_SESSION) return { label: "Next session", tone: "info", exact: "At the start of your next session" };
  const d = new Date(r.due);
  if (Number.isNaN(d.getTime())) return { label: "No time", tone: "neutral", exact: r.due };
  const n = new Date(now);
  const exact = `${WEEKDAY[d.getDay()]} ${d.getDate()} ${MONTH[d.getMonth()]} ${d.getFullYear()}, ${clock(d)}`;
  const g = groupOf({ due: r.due, status: "open" }, now);
  const done = r.status === "done";
  if (g === "overdue") return done ? { label: `${MONTH[d.getMonth()]} ${d.getDate()} ${clock(d)}`, tone: "neutral", exact } : { label: `Overdue · ${ago(now - d.getTime())}`, tone: "danger", exact };
  if (g === "today") return { label: `Today ${clock(d)}`, tone: done ? "neutral" : "warning", exact };
  if (g === "tomorrow") return { label: `Tomorrow ${clock(d)}`, tone: "neutral", exact };
  if (d.getTime() - dayStart(n) < 7 * DAY) return { label: `${WEEKDAY[d.getDay()]} ${clock(d)}`, tone: "neutral", exact };
  const year = d.getFullYear() === n.getFullYear() ? "" : ` ${d.getFullYear()}`;
  return { label: `${MONTH[d.getMonth()]} ${d.getDate()}${year} ${clock(d)}`, tone: "neutral", exact };
}

export interface Author { kind: "owner" | "manager" | "system"; name: string; /** The manager's session, for the "from chat" link. */ session?: string }
/** Who wrote a reminder, by name: "You", the manager's name (or plain "Manager" until it is known); never a raw id. */
export function authorOf(by: string, names: ReadonlyMap<string, string>): Author {
  if (by === "owner") return { kind: "owner", name: "You" };
  if (!by.startsWith("manager:")) return { kind: "system", name: "claude-manager" };
  const session = by.slice("manager:".length);
  return { kind: "manager", name: names.get(session) ?? "Manager", ...(session && session !== "unknown" ? { session } : {}) };
}

/** Last folder of a project path: the name the scope chip shows (the full path goes in its tooltip). */
export const projectName = (path: string | undefined) => path?.split("/").filter(Boolean).at(-1) ?? "Project";

export type Who = "all" | "mine" | "managers";
export type StatusView = "open" | "done";
export interface ReminderQuery { q: string; who: Who; scope: string; status: StatusView }
/** `scope` "all" = every scope, "global", or a project path. */
export const ALL_SCOPES = "all";

/** The filters as the URL holds them; anything unknown falls back to the default. */
export function queryOf(p: URLSearchParams): ReminderQuery {
  const who = p.get("who");
  return {
    q: p.get("q") ?? "",
    who: who === "mine" || who === "managers" ? who : "all",
    scope: p.get("scope") || ALL_SCOPES,
    status: p.get("status") === "done" ? "done" : "open",
  };
}
/** URL params for a query, leaving defaults out so a clean URL means no filter. */
export const paramsOf = (q: ReminderQuery): Record<string, string | undefined> => ({
  q: q.q.trim() || undefined, who: q.who === "all" ? undefined : q.who, scope: q.scope === ALL_SCOPES ? undefined : q.scope, status: q.status === "open" ? undefined : q.status,
});
export const isFiltered = (q: ReminderQuery) => !!(q.q.trim() || q.who !== "all" || q.scope !== ALL_SCOPES);

/** True when a reminder passes the search, author and scope filters (status is what the page fetches). */
export function matches(r: Reminder, q: ReminderQuery): boolean {
  const words = q.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.every((w) => r.text.toLowerCase().includes(w))) return false;
  if (q.who === "mine" && r.author !== "owner") return false;
  if (q.who === "managers" && !r.author.startsWith("manager:")) return false;
  if (q.scope === "global") return r.scope === "global";
  return q.scope === ALL_SCOPES || r.project === q.scope;
}

/** The project paths among the rows, for the scope filter, by name. */
export const projectsOf = (rows: readonly Reminder[]): string[] =>
  [...new Set(rows.flatMap((r) => (r.project ? [r.project] : [])))].sort((a, b) => projectName(a).localeCompare(projectName(b)));

/** Ids from `anchor` to `to` in list order (Shift-click); just `to` when the anchor is gone. */
export function rangeIds(order: readonly string[], anchor: string | null, to: string): string[] {
  const a = anchor ? order.indexOf(anchor) : -1;
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}
