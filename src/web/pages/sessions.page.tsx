import { useEffect, useMemo, useState } from "react";
import type { PageProps } from "@/lib/page.props.ts";
import { FAMILIES, type Page, type SessionGroups, type SessionListRow, type SessionRow, type SessionsResponse } from "../../server/dashboard.types.ts";
import { NoMatchState } from "@/components/client.table.tsx";
import { DataTable } from "@/components/data.table.tsx";
import type { FacetDef, FacetOption } from "@/components/facet.filter.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { TablePagination } from "@/components/table.pagination.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { useApi, useApiMany } from "@/lib/api.client.ts";
import { fmtProject } from "@/lib/format.ts";
import { FAMILY_ICON, NAV_ICON, STATUS_ICON, UI_ICON } from "@/lib/icon.map.ts";
import type { RoleMeta } from "@/lib/color.tokens.ts";
import { roleIcon } from "@/lib/role.icon.ts";
import { FAMILY_LABEL, type ModelFamily } from "@/lib/model.tier.ts";
import { useNow } from "@/lib/now.ts";
import type { Range } from "@/lib/range.ts";
import { STATUS_TONE } from "@/lib/status.level.ts";
import { DAY_GROUP, DAY_SORT_HINT, DEFAULT_SESSIONS_GROUP, SESSIONS_PATH, SESSION_FACET_IDS, isServerGroup, parseSessionsQuery, patchSessions, sessionsApi, sessionsApiPath, sessionsCountLabel, sessionsHref, type GroupRef, type SessionsState } from "@/lib/sessions.query.ts";
import { groupByDay, type DayGroup } from "@/lib/sessions.day.ts";
import { PermissionError, ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { SelectBox } from "@/components/project.select.tsx";
import { useArchiveFlow } from "@/components/session.archive.flow.tsx";
import { useRowSelection } from "@/components/session.archive.select.tsx";
import { ArchiveSettings, ArchivedToggle, SessionBulkBar } from "@/components/session.archive.bar.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { checkState, shownIds, splitUnarchive } from "@/lib/sessions.archive.ts";
import { useViewPrefs } from "@/lib/use.view.prefs.ts";
import { GROUP_PREVIEW_ROWS, NO_GROUP } from "@/lib/table.query.ts";
import { HEADER_LABEL, sessionColumns, sessionSelectColumn } from "./sessions.columns.tsx";
import { daySpecs, groupSpecs } from "./sessions.groups.tsx";

const TABLE_ID = "sessions";
export const RANGE_LABEL: Record<Range, string> = { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", all: "All time" };
// The first option is the default: the toolbar shows Reset whenever the group differs from it.
const GROUP_OPTIONS = [{ value: DAY_GROUP, label: "Day" }, { value: "project", label: "Project" }, { value: "family", label: "Model family" }, { value: "status", label: "Status" }, { value: NO_GROUP, label: "No grouping" }];
const GROUP_NOUN: Record<string, string> = { project: "projects", family: "families", status: "statuses" };
const FACET_LABEL = { project: "Project", family: "Model", role: "Role", status: "Status" } as const;
const FACET_ICON = { project: UI_ICON.project, family: UI_ICON.model, role: NAV_ICON.roles, status: STATUS_ICON.live };
const FIXED_FACETS: Record<string, readonly string[]> = { family: FAMILIES, status: ["live", "idle", "ended"] };

function facetOptions(id: (typeof SESSION_FACET_IDS)[number], counts: { value: string; count: number }[] = [], roles?: readonly RoleMeta[]): FacetOption[] {
  const byValue = new Map(counts.map((c) => [c.value, c.count]));
  const values = FIXED_FACETS[id] ?? counts.map((c) => c.value);
  return values.map((value) => ({
    value,
    count: byValue.get(value) ?? 0,
    label: id === "project" ? fmtProject(value) : id === "family" ? FAMILY_LABEL[value as ModelFamily] ?? value : id === "status" ? value.charAt(0).toUpperCase() + value.slice(1) : value,
    icon: id === "family" ? FAMILY_ICON[value as ModelFamily] : id === "status" ? STATUS_ICON[value as keyof typeof STATUS_ICON] : id === "role" ? roleIcon(value, roles) : undefined,
    tone: id === "status" ? STATUS_TONE[value as keyof typeof STATUS_TONE] : undefined,
  }));
}

/** Sessions table: server-side filters, facets, sorting, paging and aggregate-first grouping; all state lives in the URL hash. */
export function SessionsPage({ since, range, dataVersion, params, roles }: PageProps) {
  const state = parseSessionsQuery(params);
  const grouped = isServerGroup(state.group); // "day" groups the loaded page client-side, so it uses the plain list call
  const go = (patch: Partial<SessionsState>) => (location.hash = sessionsHref(patchSessions(state, patch), range));
  const now = useNow();
  const [retry, setRetry] = useState(0);
  const [writes, setWrites] = useState(0);
  const [open, setOpen] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const { hidden, density, toggleCol, setDensity } = useViewPrefs(TABLE_ID);
  useEffect(() => setOpen([]), [state.group]);
  const tick = dataVersion + retry + writes;
  const write = useWriteStatus();
  const canWrite = write.status === "write";
  const selection = useRowSelection();
  const flow = useArchiveFlow({ onWritten: () => { setWrites((n) => n + 1); selection.clear(); } });
  useEffect(() => selection.clear(), [state.archived]);

  // Grouped: the list call only supplies facets + total, so ask for one row.
  const listReq = sessionsApi(since, state, { facets: true, size: grouped ? 1 : undefined, range });
  const list = useApi<SessionsResponse>(listReq.path, listReq.query, tick);
  const groupsReq = grouped ? sessionsApi(since, state, { groups: true, range }) : undefined;
  const openRefs: GroupRef[] = open.map((key) => ({ by: state.group, key }));
  const groupsApi = useApi<SessionGroups>(groupsReq?.path ?? null, groupsReq?.query, tick);
  const results = useApiMany<Page<SessionRow>>(openRefs.map((only) => sessionsApiPath(since, state, { only, size: GROUP_PREVIEW_ROWS, range })), tick);

  const byDay = state.group === DAY_GROUP;
  const base = useMemo(() => sessionColumns(now, roles, (r) => `#${SESSIONS_PATH}/${encodeURIComponent(r.id)}`, state.archived, byDay ? DAY_SORT_HINT : undefined), [now, roles, state.archived, byDay]);
  const facets: FacetDef[] = SESSION_FACET_IDS.map((id) => ({
    id, label: FACET_LABEL[id], icon: FACET_ICON[id], options: facetOptions(id, list.data?.facets?.[id], roles), selected: state.filters[id] ?? [],
    onChange: (next) => go({ filters: { ...state.filters, [id]: next } }),
  }));
  const reset = () => go({ q: "", group: DEFAULT_SESSIONS_GROUP, filters: {} });

  const flat = list.data?.items;
  const days = useMemo(() => (byDay ? groupByDay(flat ?? [], now) : []), [flat, byDay, now]);
  const partial = (list.data?.total ?? 0) > (flat?.length ?? 0);
  const toggleDay = (k: string) => setCollapsed((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));

  const groupList = groupsApi.data?.groups;
  const total = grouped ? groupList?.length : list.data?.total;
  const error = grouped ? groupsApi.error : list.error;
  const pageGroups = groupList?.slice((state.page - 1) * state.size, state.page * state.size);
  const filtered = !!state.q || Object.values(state.filters).some((v) => v.length);
  const serverSpecs = pageGroups && groupSpecs(pageGroups, {
    state, since, range, open, results, toggle: (k) => setOpen((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k])),
    showAll: ({ by, key }) => go({ group: NO_GROUP, filters: { ...state.filters, [by]: [key] } }),
  });

  // Rows on screen in screen order (collapsed days and closed groups excluded): what select-all, Shift ranges and bulk actions see.
  const onScreen: SessionRow[] = grouped
    ? (pageGroups ?? []).filter((g) => open.includes(g.key)).flatMap((g) => { const p = results[sessionsApiPath(since, state, { only: { by: state.group, key: g.key }, size: GROUP_PREVIEW_ROWS, range })]; return p && !(p instanceof Error) ? p.items : []; })
    : byDay ? days.filter((d) => !collapsed.includes(d.key)).flatMap((d) => d.rows) : flat ?? [];
  const ids = onScreen.map((r) => r.id);
  const picked = shownIds(selection.selected, ids);
  const reasons = new Map((onScreen as SessionListRow[]).map((r) => [r.id, r.archived_reason])); // every sessions call returns list rows
  const restore = splitUnarchive(picked, (id) => reasons.get(id));
  const box = (all: string[], label: string) => <SelectBox state={checkState(all, selection.selected)} label={label} onPick={() => selection.toggleAll(all)} />;
  const columns = canWrite ? [sessionSelectColumn({ selected: selection.selected, header: box(ids, "Select all sessions on this page"), onPick: (r, shift) => selection.pick(ids, r.id, shift) }), ...base] : base;
  const dayBox = canWrite ? (d: DayGroup<SessionRow>) => box(d.rows.map((r) => r.id), `Select all sessions on ${d.label}`) : undefined;
  const daySpec = days.length ? daySpecs(days, { collapsed, toggle: toggleDay, partial, action: dayBox }) : undefined;
  const specs = grouped ? serverSpecs : daySpec;
  const emptyState = filtered ? <NoMatchState noun="sessions" onReset={reset} /> : state.archived ? "No archived sessions in this range." : "No sessions in this range.";
  const badge = write.status === "read-only" ? <ReadOnlyBadge /> : write.status === "error" ? <PermissionError onRetry={write.retry} /> : null;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Sessions" icon={NAV_ICON.sessions} description={`${RANGE_LABEL[range]}${state.archived ? " · Archived" : ""}`} />
      {flow.notice}
      <TableToolbar
        search={{ value: state.q, onChange: (q) => go({ q }), placeholder: "Search title, id or project…", label: "Search sessions" }}
        facets={facets}
        group={{ value: state.group, options: GROUP_OPTIONS, onChange: (group) => go({ group }) }}
        view={{
          columns: base.slice(1).filter((c) => c.hideable !== false).map((c) => ({ id: c.id, label: typeof c.header === "string" ? c.header : HEADER_LABEL[c.id] ?? c.id, visible: !hidden.includes(c.id) })),
          onToggle: toggleCol, density, onDensity: setDensity,
        }}
        onReset={reset}
        summary={<><span className="tabular-nums">{sessionsCountLabel(list.data?.total, !!list.error)}</span>{!list.error && <ArchivedToggle count={list.data?.archived_count ?? 0} shown={state.archived} onToggle={() => go({ archived: !state.archived })} />}{canWrite && <ArchiveSettings tick={tick} onSaved={() => setWrites((n) => n + 1)} />}{badge && <span className="ml-2">{badge}</span>}</>}
      />
      {canWrite && <SessionBulkBar count={picked.length} empty={restore.empty} archived={state.archived} busy={flow.busy} onArchive={() => flow.archive(picked)} onUnarchive={() => flow.unarchive(restore.manual, restore.empty)} onForget={() => flow.askForget(picked)} onClear={selection.clear} />}
      <DataTable
        label="Sessions" rows={grouped || specs ? undefined : flat} groups={specs} columns={columns} hidden={hidden} density={density}
        rowKey={(r) => r.id} rowHref={(r) => `#${SESSIONS_PATH}/${encodeURIComponent(r.id)}`}
        sort={{ key: state.sort, dir: state.dir }} onSort={(s) => go({ sort: s.key, dir: s.dir })}
        loading={grouped ? groupsApi.loading : list.loading} stale={grouped ? groupsApi.stale : list.stale} error={error && new Error(`Couldn't load sessions. ${error.message}`)} onRetry={() => setRetry((n) => n + 1)}
        empty={emptyState}
      />
      {!error && <TablePagination label="Sessions" noun={grouped ? GROUP_NOUN[state.group] : "sessions"} page={state.page} pageSize={state.size} total={total ?? 0} onPage={(page) => go({ page })} onPageSize={(size) => go({ size })} />}
      {flow.dialog}
    </div>
  );
}
