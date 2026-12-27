// Filtering "Your requests" by state: which rows there are, what matches and how many; then reading older pages for the closed ones.
import type { RequestRow, RequestState } from "../../tasks/requests.types.ts";
import { heldKey, hold, peek } from "./api.store.ts";
import { atManager, sectionOf } from "./requests.smart.ts";
import { dayOf, loadOlder, patchRequests, queryOf, requestsState, type RequestsState } from "./requests.store.ts";
import { heldName } from "./workspace.dock.read.ts";

/** In the order of the chips. */
export const FILTERS = ["all", "open", "waiting", "checking", "working", "stuck", "idle", "held", "done", "cancelled"] as const;
export type RequestFilter = (typeof FILTERS)[number];

/** Choosing a closed filter reads older pages until this many more rows match. */
export const OLDER_MATCHES = 10;

type Rows = Pick<RequestsState, "days" | "openEarlier" | "firstFrom">;

export const isClosed = (state: RequestState): boolean => state === "done" || state === "cancelled";
const isClosedFilter = (f: SmartFilter): f is "done" | "cancelled" => f === "done" || f === "cancelled";

export function matches(row: Pick<RequestRow, "state"> & Partial<Pick<RequestRow, "status">>, filter: RequestFilter): boolean {
  if (filter === "all") return true;
  if (filter === "open") return !isClosed(row.state);
  if (filter === "idle") return row.state === "next" || row.state === "received" || row.state === "paused";
  if (filter === "held") return row.state === "later" || row.state === "kept";
  return (atManager(row) ? "working" : row.state) === filter;
}

/** Every request read, once per key, newest first. */
export function knownRows(s: Rows): RequestRow[] {
  const rows = new Map<string, RequestRow>();
  // Before `firstFrom` a day is not read again, so only its closed rows still count; page one brings every open one.
  for (const d of s.days) for (const r of d.rows) if (d.day >= s.firstFrom || isClosed(r.state)) rows.set(r.key, r);
  for (const r of s.openEarlier) rows.set(r.key, r);
  return [...rows.values()].sort((a, b) => b.askedAt - a.askedAt);
}

/** What "My requests" filters on: a section of the smart order, or one of the two ways a request ends. */
export const SMART_FILTERS = ["needs", "lying", "running", "check", "next", "held", "done", "cancelled"] as const;
export type SmartPick = (typeof SMART_FILTERS)[number];
export type SmartFilter = "all" | SmartPick;

export function inFilter(row: RequestRow, filter: SmartFilter, now: number): boolean {
  if (filter === "all") return true;
  if (filter === "done" || filter === "cancelled") return row.state === filter;
  return sectionOf(row, now) === filter;
}

export const shownRows = (s: Rows, filter: SmartFilter, now = Date.now()): RequestRow[] => knownRows(s).filter((r) => inFilter(r, filter, now));

/** The rows under the day each was asked, in the order given. */
export function byDay(rows: readonly RequestRow[]): [string, RequestRow[]][] {
  const days = new Map<string, RequestRow[]>();
  for (const r of rows) {
    const day = dayOf(r.askedAt);
    const list = days.get(day);
    if (list) list.push(r);
    else days.set(day, [r]);
  }
  return [...days];
}

export function filterCounts(s: Rows & Pick<RequestsState, "closed">, now = Date.now()): Record<SmartFilter, number> {
  const rows = knownRows(s);
  const counts = Object.fromEntries((["all", ...SMART_FILTERS] as const).map((f) => [f, rows.filter((r) => inFilter(r, f, now)).length])) as Record<SmartFilter, number>;
  return { ...counts, ...s.closed };
}

/** Older pages may hold more of a closed filter; an older host sends no total, so then every page may. */
export function hasOlder(s: Rows & Pick<RequestsState, "closed" | "next">, filter: SmartFilter): boolean {
  return isClosedFilter(filter) && !!s.next && shownRows(s, filter).length < (s.closed?.[filter] ?? Infinity);
}

/** Reads older pages until more rows match, none are left, a page fails or he leaves the filter. */
export async function fillFilter(project: string, filter: SmartFilter): Promise<void> {
  const count = () => shownRows(requestsState(project), filter).length;
  const want = count() + OLDER_MATCHES;
  while (requestsState(project).filter === filter && hasOlder(requestsState(project), filter) && count() < want) {
    await loadOlder(project);
    if (requestsState(project).moreFail) return;
  }
}

const filterName = (project: string): string => heldName("ui:requests.filter", project);

export function chooseFilter(project: string, filter: SmartFilter): void {
  patchRequests(project, { filter });
  if (!queryOf(project)) hold(filterName(project), filter); // a search ends with the page
  void fillFilter(project, filter);
}

/** The filter he had picked before a reload; a name this version does not know picks nothing. */
export function restoreFilter(project: string): void {
  const kept = peek(heldKey(filterName(project)))?.data;
  const filter = SMART_FILTERS.find((f) => f === kept);
  if (filter) patchRequests(project, { filter });
}
