// Filtering "Your requests" by state: which rows there are, what matches and how many; then reading older pages for the closed ones.
import type { RequestRow, RequestState } from "../../tasks/requests.types.ts";
import { dayOf, loadOlder, patchRequests, requestsState, type RequestsState } from "./requests.store.ts";

/** In the order of the chips. */
export const FILTERS = ["all", "open", "waiting", "checking", "working", "stuck", "idle", "held", "done", "cancelled"] as const;
export type RequestFilter = (typeof FILTERS)[number];

/** Choosing a closed filter reads older pages until this many more rows match. */
export const OLDER_MATCHES = 10;

type Rows = Pick<RequestsState, "days" | "openEarlier" | "firstFrom">;

const isClosed = (state: RequestState): boolean => state === "done" || state === "cancelled";
const isClosedFilter = (f: RequestFilter): f is "done" | "cancelled" => f === "done" || f === "cancelled";

export function matches(row: Pick<RequestRow, "state">, filter: RequestFilter): boolean {
  if (filter === "all") return true;
  if (filter === "open") return !isClosed(row.state);
  if (filter === "idle") return row.state === "next" || row.state === "received" || row.state === "paused";
  if (filter === "held") return row.state === "later" || row.state === "kept";
  return row.state === filter;
}

/** Every request read, once per key, newest first. */
export function knownRows(s: Rows): RequestRow[] {
  const rows = new Map<string, RequestRow>();
  // Before `firstFrom` a day is not read again, so only its closed rows still count; page one brings every open one.
  for (const d of s.days) for (const r of d.rows) if (d.day >= s.firstFrom || isClosed(r.state)) rows.set(r.key, r);
  for (const r of s.openEarlier) rows.set(r.key, r);
  return [...rows.values()].sort((a, b) => b.askedAt - a.askedAt);
}

export const shownRows = (s: Rows, filter: RequestFilter): RequestRow[] => knownRows(s).filter((r) => matches(r, filter));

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

export function filterCounts(s: Rows & Pick<RequestsState, "closed">): Record<RequestFilter, number> {
  const rows = knownRows(s);
  const counts = Object.fromEntries(FILTERS.map((f) => [f, rows.filter((r) => matches(r, f)).length])) as Record<RequestFilter, number>;
  return { ...counts, ...s.closed };
}

/** Older pages may hold more of a closed filter; an older host sends no total, so then every page may. */
export function hasOlder(s: Rows & Pick<RequestsState, "closed" | "next">, filter: RequestFilter): boolean {
  return isClosedFilter(filter) && !!s.next && shownRows(s, filter).length < (s.closed?.[filter] ?? Infinity);
}

/** Reads older pages until more rows match, none are left, a page fails or he leaves the filter. */
export async function fillFilter(project: string, filter: RequestFilter): Promise<void> {
  const count = () => shownRows(requestsState(project), filter).length;
  const want = count() + OLDER_MATCHES;
  while (requestsState(project).filter === filter && hasOlder(requestsState(project), filter) && count() < want) {
    await loadOlder(project);
    if (requestsState(project).moreFail) return;
  }
}

export function chooseFilter(project: string, filter: RequestFilter): void {
  patchRequests(project, { filter });
  void fillFilter(project, filter);
}
