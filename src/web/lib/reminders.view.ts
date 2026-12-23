import { NEXT_SESSION } from "../../reminders/reminder.types.ts";
import { words } from "../../lang/lang.ts";
import type { Reminder } from "./reminders.client.ts";

// The Reminders list as the page shows it: time groups, the due chip, the author, and the filters kept in the URL. Pure, so
// it is tested without a browser; every date is read in the browser's local timezone.

export type GroupKey = "overdue" | "today" | "tomorrow" | "week" | "later" | "none" | "done";
const SAY = words(
  {
    overdue: "Overdue", today: "Today", tomorrow: "Tomorrow", week: "This week", later: "Later", none: "No date", done: "Done",
    weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], months: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    minutes: (n: number) => `${n}m`, hours: (n: number) => `${n}h`, days: (n: number) => `${n}d`, next: "Next session", atNext: "At the start of your next session", noTime: "No time",
    overdueBy: (ago: string) => `Overdue · ${ago}`, todayAt: (at: string) => `Today ${at}`, tomorrowAt: (at: string) => `Tomorrow ${at}`, tomorrowShort: (at: string) => `Tomorrow ${at}`,date: (month: string, day: number) => `${month} ${day}`,
    you: "You", manager: "Manager", project: "Project",
  },
  {
    overdue: "Terlambat", today: "Hari ini", tomorrow: "Besok", week: "Minggu ini", later: "Nanti", none: "Tanpa tanggal", done: "Selesai",
    weekdays: ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"], months: ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"],
    minutes: (n) => `${n} mnt`, hours: (n) => `${n} jam`, days: (n) => `${n} hr`, next: "Sesi berikutnya", atNext: "Saat sesi Anda berikutnya dimulai", noTime: "Tanpa waktu",
    overdueBy: (ago) => `Terlambat · ${ago}`, todayAt: (at) => `Hari ini ${at}`, tomorrowAt: (at) => `Besok ${at}`, tomorrowShort: (at) => `besok ${at}`,date: (month, day) => `${day} ${month}`,
    you: "Anda", manager: "Manager", project: "Proyek",
  },
);
/** Each group's heading, in the language of the page when it is read. */
export const GROUP_LABEL: Readonly<Record<GroupKey, string>> = {
  get overdue() { return SAY().overdue; }, get today() { return SAY().today; }, get tomorrow() { return SAY().tomorrow; }, get week() { return SAY().week; },
  get later() { return SAY().later; }, get none() { return SAY().none; }, get done() { return SAY().done; },
};
const ORDER: GroupKey[] = ["overdue", "today", "tomorrow", "week", "later", "none", "done"];
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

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
export const ago = (ms: number) => (ms < HOUR ? SAY().minutes(Math.max(1, Math.floor(ms / MIN))) : ms < DAY ? SAY().hours(Math.floor(ms / HOUR)) : SAY().days(Math.floor(ms / DAY)));

export type ChipTone = "danger" | "warning" | "neutral" | "info";
export interface DueChip { label: string; tone: ChipTone; /** The exact time, for the tooltip. */ exact: string }

/** "Overdue · 3d" (red), "Today 09:00" (amber), "Tomorrow 09:00", "Tue 09:00", "Dec 24 09:00", "Next session". */
export function dueChip(r: Pick<Reminder, "due" | "status">, now: number): DueChip {
  const t = SAY();
  if (r.due === NEXT_SESSION) return { label: t.next, tone: "info", exact: t.atNext };
  const d = new Date(r.due);
  if (Number.isNaN(d.getTime())) return { label: t.noTime, tone: "neutral", exact: r.due };
  const n = new Date(now);
  const month = t.months[d.getMonth()]!;
  const exact = `${t.weekdays[d.getDay()]} ${d.getDate()} ${month} ${d.getFullYear()}, ${clock(d)}`;
  const g = groupOf({ due: r.due, status: "open" }, now);
  const done = r.status === "done";
  const day = t.date(month, d.getDate());
  if (g === "overdue") return done ? { label: `${day} ${clock(d)}`, tone: "neutral", exact } : { label: t.overdueBy(ago(now - d.getTime())), tone: "danger", exact };
  if (g === "today") return { label: t.todayAt(clock(d)), tone: done ? "neutral" : "warning", exact };
  if (g === "tomorrow") return { label: t.tomorrowAt(clock(d)), tone: "neutral", exact };
  if (d.getTime() - dayStart(n) < 7 * DAY) return { label: `${t.weekdays[d.getDay()]} ${clock(d)}`, tone: "neutral", exact };
  const year = d.getFullYear() === n.getFullYear() ? "" : ` ${d.getFullYear()}`;
  return { label: `${day}${year} ${clock(d)}`, tone: "neutral", exact };
}

/** When the next thing comes, short enough for a card's closed line: the time alone today, else with its day. */
export function shortWhen(due: string, now: number): string {
  const d = new Date(due);
  const g = groupOf({ due, status: "open" }, now);
  if (due === NEXT_SESSION || Number.isNaN(d.getTime())) return dueChip({ due, status: "open" }, now).label;
  if (g === "today") return clock(d);
  return g === "tomorrow" ? SAY().tomorrowShort(clock(d)) : dueChip({ due, status: "open" }, now).label;
}

export interface Author { kind: "owner" | "manager" | "system"; name: string; /** The manager's session, for the "from chat" link. */ session?: string }
/** Who wrote a reminder, by name: "You", the manager's name (or plain "Manager" until it is known); never a raw id. */
export function authorOf(by: string, names: ReadonlyMap<string, string>): Author {
  if (by === "owner") return { kind: "owner", name: SAY().you };
  if (!by.startsWith("manager:")) return { kind: "system", name: "claude-manager" };
  const session = by.slice("manager:".length);
  return { kind: "manager", name: names.get(session) ?? SAY().manager, ...(session && session !== "unknown" ? { session } : {}) };
}

/** Last folder of a project path: the name the scope chip shows (the full path goes in its tooltip). */
export const projectName = (path: string | undefined) => path?.split("/").filter(Boolean).at(-1) ?? SAY().project;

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
