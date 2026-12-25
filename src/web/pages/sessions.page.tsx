import { useEffect, useMemo, useState } from "react";
import type { PageProps } from "@/lib/page.props.ts";
import type { Page, SessionGroups, SessionListRow, SessionsResponse, SessionsSummary } from "../../server/dashboard.types.ts";
import { NoMatchState } from "@/components/client.table.tsx";
import { DataTable } from "@/components/data.table.tsx";
import type { FacetDef, FacetOption } from "@/components/facet.filter.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { TablePagination } from "@/components/table.pagination.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { useApi, useApiMany } from "@/lib/api.client.ts";
import { fmtProject } from "@/lib/format.ts";
import { FAMILY_ICON, NAV_ICON, STATUS_ICON } from "@/lib/icon.map.ts";
import type { RoleMeta } from "@/lib/color.tokens.ts";
import { roleIcon } from "@/lib/role.icon.ts";
import { FAMILY_LABEL, type ModelFamily } from "@/lib/model.tier.ts";
import { useNow } from "@/lib/now.ts";
import { RANGE_LABEL } from "@/lib/range.ts";
import { STATUS_TONE } from "@/lib/status.level.ts";
import { DAY_GROUP, daySortHint, DEFAULT_SESSIONS_GROUP, SESSION_FACET_IDS, isServerGroup, panelHref, parseSessionsQuery, patchSessions, sessionsApi, sessionsApiPath, sessionsCountLabel, sessionsHref, summaryApi, type GroupRef, type SessionsState } from "@/lib/sessions.query.ts";
import { groupByDay, type DayGroup } from "@/lib/sessions.day.ts";
import { PermissionError, ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { SelectBox } from "@/components/project.select.tsx";
import { useArchiveFlow } from "@/components/session.archive.flow.tsx";
import { useRowSelection } from "@/components/session.archive.select.tsx";
import { SessionBulkBar } from "@/components/session.archive.bar.tsx";
import { useSessionActions } from "@/components/session.row.actions.tsx";
import { SessionSidePanel } from "@/components/session.side.panel.tsx";
import { SessionsSummaryStrip } from "@/components/sessions.summary.strip.tsx";
import { ArchivedChip, SessionsMoreMenu, SortSelect } from "@/components/sessions.toolbar.menu.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { checkState, shownIds, splitUnarchive } from "@/lib/sessions.archive.ts";
import { saveText, sessionsCsv, stepRow } from "@/lib/sessions.view.ts";
import { useViewPrefs } from "@/lib/use.view.prefs.ts";
import { GROUP_PREVIEW_ROWS, NO_GROUP } from "@/lib/table.query.ts";
import { statusWord } from "@/components/session.row.tsx";
import { words } from "../../lang/lang.ts";
import { HEADER_LABEL, sessionColumns, sessionSelectColumn } from "./sessions.columns.tsx";
import { daySpecs, groupSpecs } from "./sessions.groups.tsx";
import { FACET_ICON, FACET_LABEL, FIXED_FACETS, GROUP_NOUN, GROUP_OPTIONS, SORT_OPTIONS, TABLE_ID } from "./sessions.page.config.ts";

const SAY = words(
  {
    archivedSuffix: " · Archived", search: "Search title, id or project…", searchLabel: "Search sessions", keys: "j/k to move · Enter to open · / to search",
    loadFailed: (why: string) => `Couldn't load sessions. ${why}`, noun: "sessions", noArchived: "No archived sessions in this range.", none: "No sessions in this range.",
    appear: "Sessions appear here as Claude Code runs. Try a longer range, or", start: "start a chat in Workspace",
    selectPage: "Select all sessions on this page", selectDay: (day: string) => `Select all sessions on ${day}`,
  },
  {
    archivedSuffix: " · Diarsipkan", search: "Cari judul, id atau proyek…", searchLabel: "Cari session", keys: "j/k untuk pindah · Enter untuk membuka · / untuk mencari",
    loadFailed: (why) => `Session tidak bisa dimuat. ${why}`, noun: "session", noArchived: "Belum ada session yang diarsipkan di periode ini.", none: "Belum ada session di periode ini.",
    appear: "Session muncul di sini saat Claude Code berjalan. Coba periode yang lebih panjang, atau", start: "mulai chat di Workspace",
    selectPage: "Pilih semua session di halaman ini", selectDay: (day) => `Pilih semua session pada ${day}`,
  },
);

function facetOptions(id: (typeof SESSION_FACET_IDS)[number], counts: { value: string; count: number }[] = [], roles?: readonly RoleMeta[]): FacetOption[] {
  const byValue = new Map(counts.map((c) => [c.value, c.count]));
  const values = FIXED_FACETS[id] ?? counts.map((c) => c.value);
  return values.map((value) => ({
    value,
    count: byValue.get(value) ?? 0,
    label: id === "project" ? fmtProject(value) : id === "family" ? FAMILY_LABEL[value as ModelFamily] ?? value : id === "status" ? statusWord(value as "live" | "idle" | "ended") : value,
    icon: id === "family" ? FAMILY_ICON[value as ModelFamily] : id === "status" ? STATUS_ICON[value as keyof typeof STATUS_ICON] : id === "role" ? roleIcon(value, roles) : undefined,
    tone: id === "status" ? STATUS_TONE[value as keyof typeof STATUS_TONE] : undefined,
  }));
}

/** How often the summary strip and day totals refetch at most. */
const SUMMARY_REFRESH_MS = 30_000;

/** Keys of the list: j/k move the active row, Enter opens it in the side panel (Esc closes the panel; "/" searches, see SearchField). */
function useListKeys(ids: readonly string[], onOpen: (id: string) => void) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest("input,textarea,select,[contenteditable],dialog[open]") || document.querySelector("dialog[open]")) return;
      if (e.key === "j" || e.key === "k") {
        const next = ids[stepRow(ids.length, active ? ids.indexOf(active) : -1, e.key)];
        if (!next) return;
        e.preventDefault();
        setActive(next);
        document.querySelector(`[data-row="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "Enter" && active && ids.includes(active) && !el?.closest("a,button")) {
        e.preventDefault();
        onOpen(active);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [ids, active, onOpen]);
  return active;
}

/** Sessions: period summary, a filterable list (server-side filters, sort, paging and grouping) and a side panel per session; all state lives in the URL hash. */
export function SessionsPage({ since, range, dataVersion, params, roles }: PageProps) {
  const t = SAY();
  const state = parseSessionsQuery(params);
  const grouped = isServerGroup(state.group); // "day" groups the loaded page client-side, so it uses the plain list call
  const go = (patch: Partial<SessionsState>) => (location.hash = sessionsHref(patchSessions(state, patch), range));
  const openHref = (id: string | undefined) => panelHref(state, id, range);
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
  const actions = useSessionActions();
  const flow = useArchiveFlow({ onWritten: () => { setWrites((n) => n + 1); selection.clear(); } });
  useEffect(() => selection.clear(), [state.archived]);

  // Grouped: the list call only supplies facets + total, so ask for one row.
  const listReq = sessionsApi(since, state, { facets: true, size: grouped ? 1 : undefined, range });
  const list = useApi<SessionsResponse>(listReq.path, listReq.query, tick);
  // The strip is not shown in the archived view, and refreshes on its own clock, not on every live-data tick.
  const [sumClock, setSumClock] = useState(0);
  useEffect(() => { const t = setInterval(() => setSumClock((n) => n + 1), SUMMARY_REFRESH_MS); return () => clearInterval(t); }, []);
  const sumReq = summaryApi(since, state, range, -new Date(now).getTimezoneOffset());
  const summary = useApi<SessionsSummary>(state.archived ? null : sumReq.path, sumReq.query, sumClock + retry + writes);
  const groupsReq = grouped ? sessionsApi(since, state, { groups: true, range }) : undefined;
  const openRefs: GroupRef[] = open.map((key) => ({ by: state.group, key }));
  const groupsApi = useApi<SessionGroups>(groupsReq?.path ?? null, groupsReq?.query, tick);
  const results = useApiMany<Page<SessionListRow>>(openRefs.map((only) => sessionsApiPath(since, state, { only, size: GROUP_PREVIEW_ROWS, range })), tick);

  const byDay = state.group === DAY_GROUP;
  const period = summary.data?.current;
  const base = sessionColumns({ now, reason: state.archived, sortHint: byDay ? daySortHint() : undefined, periodCost: period?.cost_usd ?? 0, periodSessions: period?.sessions ?? 0, actions, canWrite, onArchive: (id) => flow.archive([id]) });
  const facets: FacetDef[] = SESSION_FACET_IDS.map((id) => ({
    id, label: FACET_LABEL[id], icon: FACET_ICON[id], options: facetOptions(id, list.data?.facets?.[id], roles), selected: state.filters[id] ?? [],
    onChange: (next) => go({ filters: { ...state.filters, [id]: next } }),
  }));
  const reset = () => go({ q: "", group: DEFAULT_SESSIONS_GROUP, filters: {} });

  const flat = list.data?.items;
  const days = useMemo(() => (byDay ? groupByDay(flat ?? [], now) : []), [flat, byDay, now]);
  const dayTotals = useMemo(() => new Map((summary.data?.days ?? []).map((d) => [d.key, d])), [summary.data]);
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

  // Rows on screen in screen order (collapsed days and closed groups excluded): what select-all, Shift ranges, j/k and bulk actions see.
  const onScreen: SessionListRow[] = grouped
    ? (pageGroups ?? []).filter((g) => open.includes(g.key)).flatMap((g) => { const p = results[sessionsApiPath(since, state, { only: { by: state.group, key: g.key }, size: GROUP_PREVIEW_ROWS, range })]; return p && !(p instanceof Error) ? p.items : []; })
    : byDay ? days.filter((d) => !collapsed.includes(d.key)).flatMap((d) => d.rows) : flat ?? [];
  const idKey = onScreen.map((r) => r.id).join("\n");
  const ids = useMemo(() => (idKey ? idKey.split("\n") : []), [idKey]); // stable between renders, so the key listener is not re-bound each tick
  const active = useListKeys(ids, (id) => (location.hash = openHref(id)));
  const picked = shownIds(selection.selected, ids);
  const pickedRows = onScreen.filter((r) => picked.includes(r.id));
  const reasons = new Map(onScreen.map((r) => [r.id, r.archived_reason]));
  const restore = splitUnarchive(picked, (id) => reasons.get(id));
  const box = (all: string[], label: string) => <SelectBox state={checkState(all, selection.selected)} label={label} onPick={() => selection.toggleAll(all)} />;
  const columns = canWrite ? [sessionSelectColumn({ selected: selection.selected, header: box(ids, t.selectPage), onPick: (r, shift) => selection.pick(ids, r.id, shift) }), ...base] : base;
  const dayBox = canWrite ? (d: DayGroup<SessionListRow>) => box(d.rows.map((r) => r.id), t.selectDay(d.label)) : undefined;
  const daySpec = days.length ? daySpecs(days, { collapsed, toggle: toggleDay, totals: dayTotals, action: dayBox }) : undefined;
  const specs = grouped ? (serverSpecs?.length ? serverSpecs : undefined) : daySpec;
  const tableRows = specs ? undefined : grouped ? (groupList ? [] : undefined) : flat; // no groups at all = the empty state, not a blank table
  const emptyState = filtered ? <NoMatchState noun={t.noun} onReset={reset} />
    : state.archived ? t.noArchived
    : <span className="flex flex-col items-center gap-1"><span className="text-foreground">{t.none}</span><span>{t.appear} <a className="underline" href="#/workspace">{t.start}</a>.</span></span>;
  const badge = write.status === "read-only" ? <ReadOnlyBadge /> : write.status === "error" ? <PermissionError onRetry={write.retry} /> : null;
  const exportRows = (rows: SessionListRow[]) => saveText(sessionsCsv(rows), `sessions-${new Date(now).toISOString().slice(0, 10)}.csv`);
  const panelRow = onScreen.find((r) => r.id === state.open) ?? (summary.data?.biggest?.id === state.open ? summary.data?.biggest ?? undefined : undefined);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Sessions" icon={NAV_ICON.sessions} description={`${RANGE_LABEL[range]}${state.archived ? t.archivedSuffix : ""}`} />
      {flow.notice}
      {actions.notice}
      {!state.archived && <SessionsSummaryStrip data={summary.data} periodLabel={range} openHref={(id) => openHref(id)} />}
      <TableToolbar
        search={{ value: state.q, onChange: (q) => go({ q }), placeholder: t.search, label: t.searchLabel }}
        facets={facets}
        actions={<SortSelect value={`${state.sort}:${state.dir}`} options={SORT_OPTIONS} onChange={(v) => { const [sort, dir] = v.split(":") as [string, "asc" | "desc"]; go({ sort, dir }); }} />}
        group={{ value: state.group, options: GROUP_OPTIONS, onChange: (group) => go({ group }) }}
        view={{
          columns: base.filter((c) => c.hideable !== false && c.id !== "session").map((c) => ({ id: c.id, label: typeof c.header === "string" ? c.header : HEADER_LABEL[c.id] ?? c.id, visible: !hidden.includes(c.id) })),
          onToggle: toggleCol, density, onDensity: setDensity,
        }}
        more={<SessionsMoreMenu exportCount={onScreen.length} onExport={() => exportRows(onScreen)} />}
        onReset={reset}
        summary={<span className="flex flex-wrap items-center gap-2">
          {(!!list.error || list.data === undefined) && <span className="tabular-nums">{sessionsCountLabel(list.data?.total, !!list.error)}</span>}
          {!list.error && <ArchivedChip count={list.data?.archived_count ?? 0} shown={state.archived} onToggle={() => go({ archived: !state.archived })} />}
          {badge}<span className="ml-auto text-xs text-fg-subtle max-md:hidden">{t.keys}</span>
        </span>}
      />
      {canWrite && <SessionBulkBar count={picked.length} empty={restore.empty} archived={state.archived} busy={flow.busy} onArchive={() => flow.archive(picked)} onUnarchive={() => flow.unarchive(restore.manual, restore.empty)} onForget={() => flow.askForget(picked)} onExport={() => exportRows(pickedRows)} onClear={selection.clear} />}
      <DataTable
        label="Sessions" rows={tableRows} groups={specs} columns={columns} hidden={hidden} density={density}
        rowKey={(r) => r.id} rowHref={(r) => openHref(r.id)}
        rowClass={(r) => (r.id === state.open ? "bg-accent/60" : r.id === active ? "bg-surface-hover outline-2 -outline-offset-2 outline-ring/60" : undefined)}
        sort={{ key: state.sort, dir: state.dir }} onSort={(s) => go({ sort: s.key, dir: s.dir })}
        loading={grouped ? groupsApi.loading : list.loading} stale={grouped ? groupsApi.stale : list.stale} error={error && new Error(t.loadFailed(error.message))} onRetry={() => setRetry((n) => n + 1)}
        empty={emptyState}
      />
      {!error && <TablePagination label="Sessions" noun={grouped ? GROUP_NOUN[state.group] : t.noun} page={state.page} pageSize={state.size} total={total ?? 0} onPage={(page) => go({ page })} onPageSize={(size) => go({ size })} />}
      <SessionSidePanel id={state.open} row={panelRow} tick={tick} canWrite={canWrite} actions={actions} onArchive={(id) => { flow.archive([id]); location.hash = openHref(undefined); }} onClose={() => (location.hash = openHref(undefined))} />
      {flow.dialog}
    </div>
  );
}
