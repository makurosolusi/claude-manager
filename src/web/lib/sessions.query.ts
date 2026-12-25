import { FAMILIES, SESSION_GROUPS, SESSION_SORTS, SESSION_STATUSES } from "../../server/dashboard.types.ts";
import { withQuery, type Query } from "@/lib/api.client.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { DEFAULT_RANGE, type Range } from "@/lib/range.ts";
import { NO_GROUP, parseTableQuery, patchTable, tableParams, type TableSpec, type TableState } from "@/lib/table.query.ts";

/** Sessions route path; the detail page lives at `${SESSIONS_PATH}/<id>`. */
export const SESSIONS_PATH = "/sessions";
/** Facet ids; each doubles as the URL key and the API filter param. */
export const SESSION_FACET_IDS = ["project", "family", "role", "status"] as const;

/** Client-side group: the current page's rows bucketed by local `last_ts` day. Never sent to the server (not in `SESSION_GROUPS`). */
export const DAY_GROUP = "day";
/** Default group of the Sessions page when the URL has no valid `group`. */
export const DEFAULT_SESSIONS_GROUP = DAY_GROUP;

/** URL contract of the sessions table. */
export const SESSIONS_SPEC: TableSpec = {
  sorts: SESSION_SORTS,
  defaultSort: "last",
  defaultDir: "desc",
  groups: [NO_GROUP, DAY_GROUP, ...SESSION_GROUPS],
  facets: { project: "free", family: FAMILIES, role: "free", status: SESSION_STATUSES },
};

/** Table state plus `archived` (list only archived sessions, `archived=only`) and `open`: the session shown in the side panel (`open=<id>`). */
export type SessionsState = TableState & { archived: boolean; open?: string };

/** Only sort the Day grouping allows: days are runs of consecutive rows, so any other order would scatter and repeat them. */
export const DAY_SORT = "last";
/** Hint on the Last active header while grouped by day. */
const SAY = words(
  { daySort: "Sorted by last active while grouped by day", loading: "Loading…", count: (n: number) => plural(n, "session") },
  { daySort: "Diurutkan menurut terakhir aktif selama dikelompokkan per hari", loading: "Memuat…", count: (n) => `${fmtInt(n)} session` },
);
export const daySortHint = (): string => SAY().daySort;

/** Reads the sessions URL: `group` defaults to "day" (an explicit `group=none` turns grouping off), "day" forces `DAY_SORT`, and `archived=only` switches to the archived view. */
export function parseSessionsQuery(params: URLSearchParams): SessionsState {
  const s = parseTableQuery(params, SESSIONS_SPEC);
  const group = SESSIONS_SPEC.groups.includes(params.get("group") ?? "") ? s.group : DEFAULT_SESSIONS_GROUP;
  return { ...s, group, sort: group === DAY_GROUP ? DAY_SORT : s.sort, archived: params.get("archived") === "only", open: params.get("open") || undefined };
}

/** Like `patchTable`, keeping `archived` unless the patch sets it. Picking another sort while grouped by day switches grouping off; choosing "day" resets the sort. */
export function patchSessions(s: SessionsState, patch: Partial<SessionsState>): SessionsState {
  const leaveDay = s.group === DAY_GROUP && patch.group === undefined && patch.sort !== undefined && patch.sort !== DAY_SORT;
  const next = patchTable(s, leaveDay ? { ...patch, group: NO_GROUP } : patch);
  return { ...next, sort: next.group === DAY_GROUP ? DAY_SORT : next.sort, archived: patch.archived ?? s.archived, open: "open" in patch ? patch.open : s.open };
}

/** True when the server aggregates the groups (project/family/status); "none" and "day" list plain rows. */
export const isServerGroup = (group: string) => group !== NO_GROUP && group !== DAY_GROUP;

/** One group to expand: its dimension (`by`) and value (`key`). */
export interface GroupRef { by: string; key: string }

/** Endpoint path and query of `/api/sessions[/groups]` for the table state; `only` narrows the list to one group's rows. Pass both to `useApi` so a changed query on the same endpoint keeps the old data (dimmed) instead of a skeleton. */
export function sessionsApi(since: string, s: TableState & { archived?: boolean }, o: { groups?: boolean; facets?: boolean; size?: number; only?: GroupRef; range?: Range } = {}): { path: string; query: Query } {
  // `range` is ignored by the server; it makes a range change a new resource for useApi while a sliding `since` stays a refresh.
  const q: Query = { since, range: o.range, q: s.q || undefined, archived: s.archived ? "only" : undefined };
  for (const id of SESSION_FACET_IDS) q[id] = o.only?.by === id ? [o.only.key] : (s.filters[id] ?? []);
  if (o.groups) return { path: "/api/sessions/groups", query: { ...q, by: s.group } };
  return { path: "/api/sessions", query: { ...q, sort: s.sort, dir: s.dir, page: o.only ? 1 : s.page, pageSize: o.size ?? s.size, facets: o.facets ? 1 : undefined } };
}

/** `/api/sessions/summary` for the same filters (no sort or page); `tz` = the viewer's UTC offset in minutes, for the day totals. */
export function summaryApi(since: string, s: SessionsState, range: Range | undefined, tz: number): { path: string; query: Query } {
  const { query } = sessionsApi(since, s, { range, groups: true });
  return { path: "/api/sessions/summary", query: { ...query, by: undefined, tz } };
}

/** Same as `sessionsApi` as one URL string (the key of `useApiMany` results). */
export function sessionsApiPath(since: string, s: TableState, o: Parameters<typeof sessionsApi>[2] = {}): string {
  const { path, query } = sessionsApi(since, s, o);
  return withQuery(path, query);
}

/** Hash link for table state + range; defaults are left out so URLs stay short. */
export function sessionsHref(s: TableState & { archived?: boolean; open?: string }, range: Range): string {
  const group = s.group === DEFAULT_SESSIONS_GROUP ? undefined : s.group; // "none" must stay explicit: absent means the default
  return hashHref(SESSIONS_PATH, { range: range === DEFAULT_RANGE ? undefined : range, ...tableParams(s, SESSIONS_SPEC), group, archived: s.archived ? "only" : undefined, open: s.open });
}

/** The same view with session `id` in the side panel (undefined closes it); page and everything else are kept. */
export const panelHref = (s: SessionsState, id: string | undefined, range: Range): string => sessionsHref({ ...s, open: id }, range);

/** Subtitle count: "—" on error so a stale total from the last good fetch is never shown. */
export function sessionsCountLabel(total: number | undefined, failed: boolean): string {
  if (failed) return "—";
  if (total === undefined) return SAY().loading;
  return SAY().count(total);
}
