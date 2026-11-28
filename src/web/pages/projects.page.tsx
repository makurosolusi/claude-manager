import { useEffect, useMemo, useState } from "react";
import { Inbox } from "lucide-react";
import type { PageProps } from "@/lib/page.props.ts";
import type { ProjectRow, ProjectsResponse } from "../../server/dashboard.types.ts";
import { PermissionError, ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { ClientTable, NoMatchState } from "@/components/client.table.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ProjectCell } from "@/components/project.cells.tsx";
import { projectFacets, projectGrouping } from "@/components/project.groups.tsx";
import { listSelectColumns } from "@/components/project.select.columns.tsx";
import { useHiddenFlow } from "@/components/project.select.flow.tsx";
import { useSelection } from "@/components/project.select.state.tsx";
import { BulkBar, SelectBox } from "@/components/project.select.tsx";
import { useExpansion } from "@/components/project.tree.state.tsx";
import { ProjectsModeBar } from "@/components/project.tree.toolbar.tsx";
import { ProjectTreeView } from "@/components/project.tree.view.tsx";
import { PROJECT_HIDEABLE, projectColumns } from "@/components/projects.columns.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { RANGE_LABEL } from "@/pages/sessions.page.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { hiddenVia, viaLabel } from "@/lib/projects.hidden.ts";
import { groupFromUrl, groupToUrl, orderBuckets, orderGroups, parseProjectsMode, PROJECTS_FETCH_LIMIT, PROJECTS_PATH, PROJECTS_SPEC, projectsModeParams, projectTableOptions, type ProjectsMode } from "@/lib/projects.table.ts";
import { buildTree, checkState, homeOf, selectionPaths } from "@/lib/projects.tree.ts";
import { DEFAULT_RANGE } from "@/lib/range.ts";
import { NO_GROUP } from "@/lib/table.query.ts";
import { runClientTable } from "@/lib/table.client.ts";
import { useTableView } from "@/lib/use.table.view.ts";

/** Projects as a directory tree (default) or a grouped list; search, facets, sort, hide / unhide run over one fetch. */
export function ProjectsPage({ since, range, dataVersion, params }: PageProps) {
  const [retry, setRetry] = useState(0);
  const [writes, setWrites] = useState(0);
  const mode = parseProjectsMode(params);
  const view = useTableView({ id: "projects", path: PROJECTS_PATH, params, spec: PROJECTS_SPEC, hideable: PROJECT_HIDEABLE });
  const query = { since, range, page: 1, pageSize: PROJECTS_FETCH_LIMIT, hidden: mode.hidden ? "only" : undefined };
  const { data, error, loading, stale } = useApi<ProjectsResponse>("/api/projects", query, dataVersion + retry + writes);
  const now = useNow(NOW_TICK_MS);
  const write = useWriteStatus();
  const selection = useSelection();
  const exp = useExpansion();
  const { state } = view;
  const items = data?.items;
  // The Hidden view lists everything hidden, temp dirs included; elsewhere temp waits behind its toggle (or an explicit Kind = Temp).
  const showTemp = mode.temp || mode.hidden || (state.filters.kind ?? []).includes("temp");
  const tempCount = useMemo(() => items?.filter((r) => r.kind === "temp").length ?? 0, [items]);
  const rows = useMemo(() => items && (showTemp ? items : items.filter((r) => r.kind !== "temp")), [items, showTemp]);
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
    if (!r || mode.view === "tree" || group === "none") return r;
    return { ...r, filtered: group === "kind" ? orderGroups(r.filtered, (p) => p.kind) : orderBuckets(r.filtered) }; // groups run by total cost
  }, [rows, opts, group, mode.view, JSON.stringify(state)]);
  const totalCost = useMemo(() => items?.reduce((a, r) => a + r.cost_usd, 0) ?? 0, [items]);
  const fullTree = useMemo(() => buildTree(items ?? [], { key: "cost", dir: "desc" }, true), [items]);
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
  const hrefOf = (r: ProjectRow) => hashHref("/sessions", { project: r.project, range: range === DEFAULT_RANGE ? undefined : range });
  const onMode = (m: Partial<ProjectsMode>) => { location.hash = withParams({ path: PROJECTS_PATH, params }, projectsModeParams(m)); };

  const facets = projectFacets(view, result?.counts);
  const total = data?.total ?? 0;
  const summary = error ? undefined : `${fmtInt(result?.filtered.length ?? 0)} of ${fmtInt(total)} ${mode.hidden ? "hidden " : ""}projects${total > PROJECTS_FETCH_LIMIT ? ` · Top ${PROJECTS_FETCH_LIMIT} projects by cost` : ""}`;
  const filtering = state.q !== "" || Object.values(state.filters).some((v) => v.length);
  const noData = <span className="inline-flex flex-col items-center gap-2"><Inbox aria-hidden className="size-5" />{mode.hidden ? "No hidden projects in this range." : "No projects in this range."}</span>;
  const status = write.status === "read-only" ? <ReadOnlyBadge /> : write.status === "error" ? <PermissionError onRetry={write.retry} />
    : write.status === "write" && flow.loadError ? <span role="alert" className="text-xs text-muted-foreground">Couldn't load the hidden list, so Hide is off.</span> : undefined;
  const loadError = error && new Error(`Couldn't load projects. ${error.message}`);

  const columns = useMemo(() => {
    const base = projectColumns(totalCost, now).map((c) => (c.id === "project" ? { ...c, cell: (r: ProjectRow) => <ProjectCell r={r} hideKind={group === "kind"} via={mode.hidden ? viaOf(r) : null} /> } : c));
    if (!selectable) return base;
    const page = result?.page ?? [];
    const pick = page.map((r) => ({ node: { paths: [r.project] } }));
    const header = <SelectBox state={checkState({ paths: page.map((r) => r.project) }, selection.selected)} label="Select all projects on this page" onPick={() => selection.toggleAll(page.map((r) => r.project))} />;
    const { select, action } = listSelectColumns({ selected: selection.selected, header, hiddenMode: mode.hidden, onPick: (r, shift) => selection.pick(pick, page.indexOf(r), shift), onAction: (r) => apply(new Set([r.project])) });
    return [select, ...base, action];
  }, [totalCost, now, group, mode.hidden, selectable, result, selection.selected, flow.entries]);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Projects" icon={NAV_ICON.projects} description={RANGE_LABEL[range]} />
      {flow.notice}
      <ProjectsModeBar mode={mode} onMode={onMode} tempCount={tempCount} hiddenCount={data?.hidden_count} status={status}
        onExpandAll={mode.view === "tree" ? exp.expandAll : undefined} onCollapseAll={mode.view === "tree" ? exp.collapseAll : undefined} />
      {selectable && <BulkBar count={shown.size} unhide={mode.hidden} onApply={() => apply(shown)} onClear={selection.clear} />}
      {mode.view === "tree" ? (
        <div className="flex flex-col gap-3">
          <TableToolbar search={{ value: state.q, onChange: (q) => view.go({ q }), placeholder: "Search name or path…", label: "Search projects" }} facets={facets} view={view.viewProps} onReset={view.reset} summary={summary} />
          <ProjectTreeView
            rows={error ? undefined : result?.filtered} q={state.q} sort={{ key: state.sort, dir: state.dir }} onSort={(s) => view.go({ sort: s.key, dir: s.dir })}
            expansion={exp.expansion} onToggle={exp.toggle} selection={selection} selectable={selectable} hiddenMode={mode.hidden}
            viaOf={viaOf} onAction={(n) => apply(new Set(n.paths))} hrefOf={hrefOf} now={now} totalCost={totalCost} hiddenCols={view.hidden} density={view.density}
            stale={stale} error={loadError} onRetry={() => setRetry((n) => n + 1)} empty={filtering ? <NoMatchState noun="projects" onReset={view.reset} /> : noData}
          />
        </div>
      ) : (
        <ClientTable label="Projects" noun="projects" empty={noData} view={tableView} columns={columns} facets={facets} searchPlaceholder="Search name or path…"
          grouping={projectGrouping(group)} result={result} summary={summary} rowKey={(r) => r.project} rowHref={hrefOf}
          loading={loading} stale={stale} error={loadError} onRetry={() => setRetry((n) => n + 1)} />
      )}
      {flow.dialog}
    </div>
  );
}
