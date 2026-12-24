import type { HistoryOutcome, HistorySession } from "../../browser/browser.history.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { Query } from "./api.client.ts";
import type { ToneKey } from "./color.tokens.ts";
import { homeFromCwds, projectLabel } from "./managers.list.ts";
import { words } from "../../lang/lang.ts";

// Pure view logic of the Browser page's History tab: the filters and the request they make, the day groups of the
// list and the colour of each outcome.

/** Sessions per page of the list. */
export const HISTORY_PAGE = 20;
const DAY_MS = 24 * 3_600_000;

/** The History filters: a manager id, a project name, an outcome, and a first and last day (`YYYY-MM-DD`, local). */
export interface HistoryFilters { manager: string; project: string; outcome: HistoryOutcome | ""; from: string; to: string }
export const NO_FILTERS: HistoryFilters = { manager: "", project: "", outcome: "", from: "", to: "" };

type ManagerFields = Pick<ManagerRow, "id" | "cwd">;

/** The project name of each manager, keyed by id (the same name driverOf shows). */
export function projectsOf(managers: readonly ManagerFields[]): Map<string, string> {
  const home = homeFromCwds(managers.map((m) => m.cwd));
  return new Map(managers.map((m) => [m.id, projectLabel(m.cwd, home).name]));
}

/** The project names to pick from, each once, sorted. */
export const projectNames = (managers: readonly ManagerFields[]): string[] => [...new Set(projectsOf(managers).values())].sort();

/** The managers the filters ask for: the one picked, else every manager of the picked project, else none (all). */
export function byIds(f: Pick<HistoryFilters, "manager" | "project">, managers: readonly ManagerFields[]): string[] {
  if (f.manager) return [f.manager];
  if (!f.project) return [];
  return [...projectsOf(managers)].filter(([, name]) => name === f.project).map(([id]) => id);
}

/** How many filters are set: the phone's "Filters (n)" button. */
export const filterCount = (f: HistoryFilters): number => Object.values(f).filter(Boolean).length;

/**
 * The list query for the filters and page: `by` is a comma list of manager ids (the server's format), the day boxes
 * become the start of the first day and the end of the last.
 */
export function historyQuery(f: HistoryFilters, page: number, managers: readonly ManagerFields[]): Query {
  const day = (v: string) => (v ? new Date(`${v}T00:00:00`).getTime() : undefined);
  const to = day(f.to);
  return { by: byIds(f, managers).join(","), outcome: f.outcome, from: day(f.from), to: to === undefined ? undefined : to + DAY_MS - 1, limit: HISTORY_PAGE, offset: page * HISTORY_PAGE };
}

/** A run of sessions whose last activity fell on one local day. */
export interface DayGroup<S> { key: string; label: string; sessions: S[] }

const dayKey = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
const dateFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
const dateYearFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const dateFmtId = new Intl.DateTimeFormat("id-ID", { weekday: "short", month: "short", day: "numeric" });
const dateYearFmtId = new Intl.DateTimeFormat("id-ID", { month: "short", day: "numeric", year: "numeric" });

const SAY = words(
  { today: "Today", yesterday: "Yesterday", date: (ts: number) => dateFmt.format(ts), dateYear: (ts: number) => dateYearFmt.format(ts) },
  { today: "Hari ini", yesterday: "Kemarin", date: (ts) => dateFmtId.format(ts), dateYear: (ts) => dateYearFmtId.format(ts) },
);

/** "Today", "Yesterday", "Mon, Jan 12", or with the year when it is not this one. */
export function dayLabel(ts: number, now: number): string {
  const t = SAY();
  if (dayKey(ts) === dayKey(now)) return t.today;
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (dayKey(ts) === dayKey(y.getTime())) return t.yesterday;
  return new Date(ts).getFullYear() === new Date(now).getFullYear() ? t.date(ts) : t.dateYear(ts);
}

/** Sessions (newest activity first, as listed) in day groups by their last activity, in the same order. */
export function dayGroups<S extends Pick<HistorySession, "lastTs">>(sessions: readonly S[], now: number): DayGroup<S>[] {
  const out: DayGroup<S>[] = [];
  for (const s of sessions) {
    const key = dayKey(s.lastTs);
    const last = out.at(-1);
    if (last?.key === key) last.sessions.push(s);
    else out.push({ key, label: dayLabel(s.lastTs, now), sessions: [s] });
  }
  return out;
}

/** The colour of each outcome's pill. */
export const OUTCOME_TONE: Record<HistoryOutcome, ToneKey> = { done: "success", failed: "danger", stopped: "warning", open: "info" };
