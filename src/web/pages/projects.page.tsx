import { useCallback, useEffect, useMemo, useState } from "react";
import { Inbox } from "lucide-react";
import type { PageProps } from "@/lib/page.props.ts";
import type { ProjectInsightsResponse, ProjectRow, ProjectsResponse } from "../../server/dashboard.types.ts";
import { PermissionError, ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import type { RowMenuItem } from "@/components/claude.row.menu.tsx";
import { ClientTable, NoMatchState } from "@/components/client.table.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ProjectCell } from "@/components/project.cells.tsx";
import { ProjectDetailSheet } from "@/components/project.detail.tsx";
import { projectFacets, projectGrouping } from "@/components/project.groups.tsx";
import { ProjectGrid } from "@/components/project.grid.tsx";
import { listSelectColumns } from "@/components/project.select.columns.tsx";
import { useHiddenFlow } from "@/components/project.select.flow.tsx";
import { useSelection } from "@/components/project.select.state.tsx";
import { BulkBar, SelectBox } from "@/components/project.select.tsx";
import { ProjectsSummaryStrip } from "@/components/project.summary.tsx";
import { useExpansion } from "@/components/project.tree.state.tsx";
import { ProjectsModeBar } from "@/components/project.tree.toolbar.tsx";
import { ProjectTreeView } from "@/components/project.tree.view.tsx";
import { PROJECT_HIDEABLE, projectColumns, scrollingColumns } from "@/components/projects.columns.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { fmtInt } from "@/lib/format.ts";
import { withParams } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { useProjectExtras } from "@/lib/projects.extras.ts";
import { hiddenVia, viaLabel } from "@/lib/projects.hidden.ts";
import { cacheHealth, groupFromUrl, groupToUrl, orderBuckets, orderGroups, parseProjectsMode, PROJECTS_FETCH_LIMIT, PROJECTS_PATH, PROJECTS_SPEC, projectsModeParams, projectTableOptions, type ProjectsMode } from "@/lib/projects.table.ts";
import { buildTree, checkState, homeOf, selectionPaths } from "@/lib/projects.tree.ts";
import { foldWorktrees, isAside, projectLinks, projectsSummary, UNKNOWN_PROJECT, type ProjectCardModel } from "@/lib/projects.view.ts";
import { DEFAULT_RANGE, periodLabel, RANGE_LABEL } from "@/lib/range.ts";
import { words } from "../../lang/lang.ts";
import { NO_GROUP } from "@/lib/table.query.ts";
import { runClientTable } from "@/lib/table.client.ts";
import { useTableView } from "@/lib/use.table.view.ts";

const SAY = words(
  {
    hide: "Hide", unhide: "Unhide", inWorkspace: "Open in Workspace", openChat: "Open manager chat", newChat: "Chat with a manager", sessions: "Sessions", memory: "Memory", copyPath: "Copy path",
    count: (shown: string, total: string, hidden: boolean) => `${shown} of ${total} ${hidden ? "hidden " : ""}projects`,
    top: (n: number) => `Top ${n} projects by cost`, noun: "projects",
    noHidden: "No hidden projects in this range. Try a longer range.", none: "No projects in this range. Try a longer range, or start a chat in Workspace.",
    noHiddenList: "Couldn't load the hidden list, so Hide is off.", loadFailed: (why: string) => `Couldn't load projects. ${why}`,
    search: "Search name or path…", searchLabel: "Search projects", selectPage: "Select all projects on this page",
    title: "Projects", about: (range: string) => `What you work on and what's happening there · ${range}`,
  },
  {
    hide: "Sembunyikan", unhide: "Tampilkan lagi", inWorkspace: "Buka di Workspace", openChat: "Buka chat manager", newChat: "Chat dengan manager", sessions: "Session", memory: "Memory", copyPath: "Salin path",
    count: (shown, total, hidden) => `${shown} dari ${total} proyek${hidden ? " tersembunyi" : ""}`,
    top: (n) => `${n} proyek dengan biaya terbesar`, noun: "proyek",
    noHidden: "Tidak ada proyek tersembunyi di rentang waktu ini. Coba rentang lebih panjang.", none: "Tidak ada proyek di rentang waktu ini. Coba rentang lebih panjang, atau mulai chat di Workspace.",
    noHiddenList: "List tersembunyi gagal dimuat, jadi tombol sembunyikan dimatikan.", loadFailed: (why) => `Proyek gagal dimuat. ${why}`,
    search: "Cari nama atau path…", searchLabel: "Cari proyek", selectPage: "Pilih semua proyek di halaman ini",
    title: "Projects", about: (range) => `Apa yang Anda kerjakan dan apa yang terjadi di sana · ${range}`,
  },
);
/** Projects as cards (default), a dense list or the folder tree; summary strip, search, facets, sort and a deep-linked side panel over one fetch. */
export function ProjectsPage({ since, range, dataVersion, params }: PageProps) {
  const [retry, setRetry] = useState(0);
  const [writes, setWrites] = useState(0);
  const mode = parseProjectsMode(params);
  const view = useTableView({ id: "projects", path: PROJECTS_PATH, params, spec: PROJECTS_SPEC, hideable: PROJECT_HIDEABLE });
  const query = { since, range, page: 1, pageSize: PROJECTS_FETCH_LIMIT, hidden: mode.hidden ? "only" : undefined };
  const { data, error, loading, stale } = useApi<ProjectsResponse>("/api/projects", query, dataVersion + retry + writes);
  // Sparklines, agents and the previous period load after the list, so the list never waits on them.
  const insightsApi = useApi<ProjectInsightsResponse>(data ? "/api/projects/insights" : null, query, dataVersion + retry + writes);
  const insights = useMemo(() => insightsApi.data && new Map(insightsApi.data.items.map((i) => [i.project, i])), [insightsApi.data]);
  const extras = useProjectExtras(dataVersion + retry);
  const now = useNow(NOW_TICK_MS);
  const write = useWriteStatus();
  const selection = useSelection();
  const exp = useExpansion();
  const { state } = view;
  const items = data?.items;
  // The Hidden view lists everything hidden, temp dirs included; elsewhere temp waits behind its toggle (or an explicit Kind = Temp).
  const showTemp = mode.temp || mode.hidden || (state.filters.kind ?? []).some((k) => k === "temp" || k === "missing");
  const tempCount = useMemo(() => items?.filter(isAside).length ?? 0, [items]);
  const real = useMemo(() => items?.filter((r) => !isAside(r)), [items]);
  const rows = showTemp ? items : real;
  const aside = useMemo(() => (showTemp ? undefined : { count: tempCount, cost: items?.filter(isAside).reduce((a, r) => a + r.cost_usd, 0) ?? 0 }), [items, showTemp, tempCount]);
  const home = useMemo(() => homeOf(items ?? []), [items]);
  const paths = useMemo(() => items?.map((r) => r.project) ?? [], [items]);
  const flow = useHiddenFlow({ projects: paths, home, tick: dataVersion + retry, onWritten: () => { setWrites((n) => n + 1); selection.clear(); } });
  const selectable = write.status === "write" && flow.ready;
  useEffect(() => selection.clear(), [mode.hidden, mode.view]);

  const group = groupFromUrl(state.group);
  // ClientTable only knows NO_GROUP = flat, so hand it the resolved grouping and map its group changes back to URL values.
  const tableView = useMemo(
    () => ({ ...view, state: { ...state, group: group === "none" ? NO_GROUP : group }, go: (p: Parameters<typeof view.go>[0]) => view.go(p.group === undefined ? p : { ...p, group: groupToUrl(p.group) }) }),
    [view, group],
  );
  const opts = useMemo(() => projectTableOptions(now), [now]);
  const result = useMemo(() => {
    const r = rows ? runClientTable(rows, state, opts) : undefined;
    if (!r || mode.view !== "list" || group === "none") return r;
    return { ...r, filtered: group === "kind" ? orderGroups(r.filtered, (p) => p.kind) : orderBuckets(r.filtered) }; // groups run by total cost
  }, [rows, opts, group, mode.view, JSON.stringify(state)]);
  // Share is of the listed projects, so cards, list and strip add up to the same total.
  const totalCost = useMemo(() => rows?.reduce((a, r) => a + r.cost_usd, 0) ?? 0, [rows]);
  const fullTree = useMemo(() => buildTree(items ?? [], { key: "cost", dir: "desc" }, true), [items]);
  const cards = useMemo(() => result && foldWorktrees(result.filtered, opts.sort[state.sort], state.dir), [result, opts, state.sort, state.dir]);
  const summary = useMemo(() => (rows ? projectsSummary(rows, insights, now) : undefined), [rows, insights, now]);
  const poorCache = useMemo(() => real?.filter((r) => r.requests > 0 && cacheHealth(r) === "poor").length ?? 0, [real]);
  const shown = useMemo(() => {
    const on = new Set(result?.filtered.map((r) => r.project));
    return new Set([...selection.selected].filter((p) => on.has(p)));
  }, [result, selection.selected]);

  // Hide sends folder paths for fully selected folders (compressed); Unhide removes every entry that hides a selected project.
  const apply = (sel: ReadonlySet<string>) => {
    if (mode.hidden) return flow.ask("remove", [...sel]);
    const s = selectionPaths(fullTree, sel);
    flow.ask("add", s.paths, s.folders, sel);
  };
  const viaOf = (r: ProjectRow) => { const v = hiddenVia(r.project, flow.entries); return v ? viaLabel(v, home) : null; };
  const route = { path: PROJECTS_PATH, params };
  const openHref = useCallback((project: string) => withParams({ path: PROJECTS_PATH, params }, projectsModeParams({ open: project })), [params]);
  const onMode = (m: Partial<ProjectsMode>) => { location.hash = withParams(route, projectsModeParams(m)); };
  const toggleFilter = (id: string, value: string) => {
    const on = (state.filters[id] ?? []).includes(value);
    view.go({ filters: { ...state.filters, [id]: on ? [] : [value] } });
  };
  const rangeParam = range === DEFAULT_RANGE ? undefined : range;
  const t = SAY();
  const menuOf = (c: ProjectCardModel): RowMenuItem[] => {
    const r = c.row;
    const hide: RowMenuItem[] = selectable ? [{ id: "hide", label: mode.hidden ? t.unhide : t.hide,destructive: !mode.hidden, onSelect: () => apply(new Set([r.project, ...c.worktrees.map((w) => w.project)])) }] : [];
    if (r.synthetic) return []; // a made-up parent: nothing of its own to open or hide
    if (r.project === UNKNOWN_PROJECT) return hide; // no folder: nothing to open, chat in or copy
    const links = projectLinks(r.project, extras.managers.get(r.project), rangeParam, extras.memory.get(r.project)?.key);
    const go = (href: string) => () => { location.hash = href.slice(1); };
    return [
      { id: "workspace", label: t.inWorkspace, onSelect: go(links.workspace) },
      { id: "chat", label: extras.managers.has(r.project) ? t.openChat : t.newChat, onSelect: go(links.chat) },
      { id: "sessions", label: t.sessions, onSelect: go(links.sessions) },
      { id: "memory", label: t.memory, onSelect: go(links.memory) },
      { id: "copy", label: t.copyPath,onSelect: () => void navigator.clipboard?.writeText(r.project).catch((e: unknown) => console.warn(`projects: could not copy the path of ${r.name}`, e)) },
      ...hide,
    ];
  };

  const facets = projectFacets(view, result?.counts);
  const total = data?.total ?? 0;
  const count = error ? undefined : `${t.count(fmtInt(result?.filtered.length ?? 0), fmtInt(total), mode.hidden)}${total > PROJECTS_FETCH_LIMIT ? ` · ${t.top(PROJECTS_FETCH_LIMIT)}` : ""}`;
  const filtering = state.q !== "" || Object.values(state.filters).some((v) => v.length);
  const noData = <span className="inline-flex flex-col items-center gap-2"><Inbox aria-hidden className="size-5" />{mode.hidden ? t.noHidden : t.none}</span>;
  const empty = filtering ? <NoMatchState noun={t.noun} onReset={view.reset} /> : noData;
  const status = write.status === "read-only" ? <ReadOnlyBadge /> : write.status === "error" ? <PermissionError onRetry={write.retry} />
    : write.status === "write" && flow.loadError ? <span role="alert" className="text-xs text-muted-foreground">{t.noHiddenList}</span> : undefined;
  const loadError = error && new Error(t.loadFailed(error.message));
  const toolbar = <TableToolbar search={{ value: state.q, onChange: (q) => view.go({ q }), placeholder: t.search, label: t.searchLabel }} facets={facets} view={mode.view === "tree" ? view.viewProps : undefined} onReset={view.reset} summary={count} />;
  const openRow = mode.open ? items?.find((r) => r.project === mode.open) ?? null : null;

  const columns = useMemo(() => {
    const base = scrollingColumns(projectColumns(totalCost, now)).map((c) => (c.id === "project" ? { ...c, cell: (r: ProjectRow) => <ProjectCell r={r} hideKind={group === "kind"} via={mode.hidden ? viaOf(r) : null} /> } : c));
    if (!selectable) return base;
    const page = result?.page ?? [];
    const pick = page.map((r) => ({ node: { paths: [r.project] } }));
    const header = <SelectBox state={checkState({ paths: page.map((r) => r.project) }, selection.selected)} label={t.selectPage} onPick={() => selection.toggleAll(page.map((r) => r.project))} />;
    const { select, action } = listSelectColumns({ selected: selection.selected, header, hiddenMode: mode.hidden, onPick: (r, shift) => selection.pick(pick, page.indexOf(r), shift), onAction: (r) => apply(new Set([r.project])) });
    return [select, ...base, action];
  }, [totalCost, now, group, mode.hidden, selectable, result, selection.selected, flow.entries]);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t.title} icon={NAV_ICON.projects} description={t.about(RANGE_LABEL[range])} />
      {flow.notice}
      {!mode.hidden && (
        <ProjectsSummaryStrip summary={error ? undefined : summary} period={periodLabel(range)} poorCache={poorCache}
          liveOn={(state.filters.status ?? []).join() === "live"} costOn={state.sort === "cost"} poorOn={(state.filters.cache ?? []).join() === "poor"}
          onLive={() => toggleFilter("status", "live")} onCost={() => view.go({ sort: "cost", dir: "desc" })} onTop={(p) => { location.hash = openHref(p).slice(1); }} onPoor={() => toggleFilter("cache", "poor")}
          aside={error ? undefined : aside} onShowAside={() => onMode({ temp: true })} />
      )}
      <ProjectsModeBar mode={mode} onMode={onMode} sort={state.sort} onSort={(sort, dir) => view.go({ sort, dir })} tempCount={tempCount} hiddenCount={data?.hidden_count} status={status}
        onExpandAll={mode.view === "tree" ? exp.expandAll : undefined} onCollapseAll={mode.view === "tree" ? exp.collapseAll : undefined} />
      {selectable && mode.view !== "grid" && <BulkBar count={shown.size} unhide={mode.hidden} onApply={() => apply(shown)} onClear={selection.clear} />}
      {mode.view === "grid" && (
        <div className="flex flex-col gap-3">
          {toolbar}
          <ProjectGrid cards={error ? undefined : cards} insights={insights} now={now} totalCost={totalCost} managers={extras.managers} hrefOf={openHref} menuOf={menuOf}
            stale={stale} error={loadError} onRetry={() => setRetry((n) => n + 1)} empty={empty} />
        </div>
      )}
      {mode.view === "tree" && (
        <div className="flex flex-col gap-3">
          {toolbar}
          <ProjectTreeView
            rows={error ? undefined : result?.filtered} q={state.q} sort={{ key: state.sort, dir: state.dir }} onSort={(s) => view.go({ sort: s.key, dir: s.dir })}
            expansion={exp.expansion} onToggle={exp.toggle} selection={selection} selectable={selectable} hiddenMode={mode.hidden}
            viaOf={viaOf} onAction={(n) => apply(new Set(n.paths))} hrefOf={(r) => openHref(r.project)} now={now} totalCost={totalCost} hiddenCols={view.hidden} density={view.density}
            stale={stale} error={loadError} onRetry={() => setRetry((n) => n + 1)} empty={empty}
          />
        </div>
      )}
      {mode.view === "list" && (
        <ClientTable label={t.title} noun={t.noun} empty={noData} view={tableView} columns={columns} facets={facets} searchPlaceholder={t.search}
          grouping={projectGrouping(group)} result={result} summary={count} rowKey={(r) => r.project} rowHref={(r) => openHref(r.project)}
          loading={loading} stale={stale} error={loadError} onRetry={() => setRetry((n) => n + 1)} />
      )}
      <ProjectDetailSheet row={openRow} missing={!!mode.open && !!items && !openRow} truncated={!!data && data.total > data.items.length} agents={openRow ? insights?.get(openRow.project)?.agents : undefined} since={since} range={rangeParam} now={now}
        managers={openRow ? extras.managers.get(openRow.project) ?? [] : []} memory={openRow ? extras.memory.get(openRow.project) : undefined} tick={dataVersion + retry}
        onHide={selectable && openRow && !mode.hidden ? () => apply(new Set([openRow.project])) : undefined} onClose={() => onMode({ open: null })} />
      {flow.dialog}
    </div>
  );
}
