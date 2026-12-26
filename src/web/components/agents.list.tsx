import { useMemo, useState, type ReactNode } from "react";
import { ArrowDownUp, ArrowUpCircle, LayoutGrid, List, Network, PackageOpen } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { AgentRow, AgentsResponse } from "../../server/agents.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { AGENT_HIDEABLE, agentColumns } from "@/components/agents.columns.tsx";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { ClientTable, NoMatchState, type ClientGrouping } from "@/components/client.table.tsx";
import type { Column } from "@/components/data.table.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { TablePagination } from "@/components/table.pagination.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED_BUTTON } from "@/lib/selected.style.ts";
import { unknownStatusLabel, type AgentTab } from "@/lib/agents.owner.ts";
import { loadLayout, runAgents, saveLayout, SOURCE_LABEL, type AgentsCtx, type AgentsLayout } from "@/lib/agents.facets.ts";
import { AGENT_SOURCES, AGENTS_DEFAULT_GROUP, AGENTS_PATH, AGENTS_SPEC, TIER_NONE, TIER_PINNED, agentGroupKey, levelLabel, orderByGroup } from "@/lib/agents.table.ts";
import type { RoleMeta } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { NAV_ICON, TIER_ICON, UI_ICON } from "@/lib/icon.map.ts";
import type { TierKey } from "@/lib/model.tier.ts";
import { patchTable, tableParams, type TableState } from "@/lib/table.query.ts";
import { facetOptions, useTableView, type TableView } from "@/lib/use.table.view.ts";
import { words } from "../../lang/lang.ts";

/** Card grid: one column on phones, as many 300 px columns as fit above. */
const GRID = "grid gap-4 grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(300px,1fr))]";
const cap = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
const SAY = words(
  {
    kinds: { preset: "claude-manager", custom: "Yours", external: "Other owner" } as Record<string, string>,
    pinned: "Pinned", on: "On", off: "Off",
    name: "Name", recent: "Recently used", mostRequests: "Most requests", highestCost: "Highest cost",
    loading: "Loading agents", select: "Select", actions: "Actions", noTier: "No tier", tier: "Tier", owner: "Owner", scope: "Scope", noGrouping: "No grouping",
    source: "Source", division: "Division", status: "Status", update: "Has update", hasUpdate: "Has an update", upToDate: "Up to date",
    failed: (why: string) => `Couldn't load agents. ${why}`, search: "Search name, description or tool…", searchLabel: "Search agents",
    sort: "Sort", layout: "Layout", grid: "Grid", list: "List", agents: "Agents", noun: "agents", retry: "Try again",
  },
  {
    kinds: { preset: "claude-manager", custom: "Milik Anda", external: "Pemilik lain" } as Record<string, string>,
    pinned: "Dikunci", on: "Aktif", off: "Mati",
    name: "Nama", recent: "Terakhir dipakai", mostRequests: "Permintaan terbanyak", highestCost: "Biaya tertinggi",
    loading: "Memuat agent", select: "Pilih", actions: "Aksi", noTier: "Tanpa tier", tier: "Tier", owner: "Pemilik", scope: "Cakupan", noGrouping: "Tanpa kelompok",
    source: "Sumber", division: "Divisi", status: "Status", update: "Pembaruan", hasUpdate: "Ada pembaruan", upToDate: "Sudah terbaru",
    failed: (why) => `Agent gagal dimuat. ${why}`, search: "Cari nama, deskripsi, atau tool…", searchLabel: "Cari agent",
    sort: "Urutkan", layout: "Tampilan", grid: "Grid", list: "List", agents: "Agent", noun: "agent", retry: "Coba lagi",
  },
);
const KINDS = ["preset", "custom", "external"], TIERS = ["think", "work", "basic", TIER_PINNED, TIER_NONE];
const SCOPES = ["user", "project", "both", "none"], STATUSES = ["enabled", "disabled", "unknown"];
const opts = (vs: readonly string[]) => vs.map((value) => ({ value, label: SAY().kinds[value] ?? (value === TIER_PINNED ? SAY().pinned : value === "enabled" ? SAY().on : value === "disabled" ? SAY().off : value === "unknown" ? unknownStatusLabel() : cap(value)), icon: Object.hasOwn(TIER_ICON, value) ? TIER_ICON[value as TierKey] : undefined }));
/** Phones: the filter chip row scrolls sideways; its right edge fades so it is clear more chips follow. */
const CHIPS_FADE = "max-sm:[&_.overflow-x-auto]:[mask-image:linear-gradient(to_right,#000_80%,transparent)] max-sm:[&_.overflow-x-auto]:pr-10";

/** Sort choices of the grid (the list sorts from its column headers). */
export const SORTS = [
  { value: "name:asc", get label() { return SAY().name; } }, { value: "last:desc", get label() { return SAY().recent; } },
  { value: "requests:desc", get label() { return SAY().mostRequests; } }, { value: "cost:desc", get label() { return SAY().highestCost; } },
] as const;

/** Table (List) when the URL says `layout=table` or names a group (old links), Grid when it says `layout=cards`, else the saved choice. */
export const isTableLayout = (params: URLSearchParams, saved: AgentsLayout = "grid"): boolean =>
  params.has("layout") ? params.get("layout") === "table" : params.has("group") || saved === "list";

/** View whose default group is the level: the URL carries `group` only when it differs, so "No grouping" is written out as `group=none`. */
export function useAgentsView(params: URLSearchParams, tab: AgentTab): TableView {
  const base = useTableView({ id: "agents", path: AGENTS_PATH, params, spec: AGENTS_SPEC, hideable: AGENT_HIDEABLE });
  const state: TableState = { ...base.state, group: params.has("group") ? base.state.group : AGENTS_DEFAULT_GROUP };
  const go = (patch: Partial<TableState>) => {
    const next = patchTable(state, patch);
    location.hash = withParams({ path: AGENTS_PATH, params }, { ...tableParams(next, AGENTS_SPEC), tab, group: next.group === AGENTS_DEFAULT_GROUP ? undefined : next.group });
  };
  return { ...base, state, go, reset: () => go({ q: "", group: AGENTS_DEFAULT_GROUP, filters: {} }) };
}

interface Props {
  tab: Exclude<AgentTab, "usage">;
  params: URLSearchParams;
  view: TableView;
  /** The tab's own agents; undefined while loading. */
  rows: AgentRow[] | undefined;
  data: AgentsResponse | undefined;
  ctx: AgentsCtx;
  /** Explicit divisions, for the Division facet. */
  divisions: readonly { id: string; name: string }[];
  roles?: readonly RoleMeta[];
  policy?: PolicyResponse;
  empty: ReactNode;
  summary: ReactNode;
  card: (r: AgentRow) => ReactNode;
  /** List-mode controls: the selection checkbox (team tab) and the "⋯" menu. */
  select?: (r: AgentRow) => ReactNode;
  menu: (r: AgentRow) => ReactNode;
  loading: boolean; stale?: boolean; error?: Error;
  onRetry: () => void;
}

function Skeleton() {
  return (
    <div role="status" aria-busy="true" aria-label={SAY().loading} className={GRID}>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex h-64 flex-col gap-3 rounded-xl bg-card p-4">
          <div className="flex gap-3"><div className="size-16 shrink-0 rounded-full bg-muted motion-safe:animate-pulse sm:size-24" /><div className="flex flex-1 flex-col gap-2"><div className="h-5 w-1/2 rounded bg-muted motion-safe:animate-pulse" /><div className="h-4 w-3/4 rounded bg-muted motion-safe:animate-pulse" /></div></div>
          <div className="flex gap-1.5">{[0, 1, 2].map((j) => <div key={j} className="h-5 w-16 rounded-sm bg-muted motion-safe:animate-pulse" />)}</div>
          <div className="mt-auto h-4 w-2/3 rounded bg-muted motion-safe:animate-pulse" />
        </div>
      ))}
    </div>
  );
}

/** One tab's agents with search, facets and sort, as a card grid or as a list (table). */
export function AgentsList({ tab, params, view, rows, data, ctx, divisions, roles, policy, empty, summary, card, select, menu, loading, stale, error, onRetry }: Props) {
  const { state } = view;
  const say = SAY();
  const [saved, setSaved] = useState<AgentsLayout>(loadLayout);
  const table = isTableLayout(params, saved);
  const result = useMemo(() => {
    if (!rows) return undefined;
    const r = runAgents(rows, state, ctx, table);
    return { ...r, filtered: orderByGroup(r.filtered, state.group) };
  }, [rows, table, JSON.stringify(state), ctx]);
  const rerouted = !!rows?.some((r) => (r.usage.rerouted_pct ?? 0) > 0);
  const columns = useMemo((): Column<AgentRow>[] => [
    ...(select ? [{ id: "select", header: <span className="sr-only">{say.select}</span>, width: "w-10", cell: select }] : []),
    ...agentColumns(roles, data?.tiers, rerouted, state.group !== "tier", policy),
    { id: "menu", header: <span className="sr-only">{say.actions}</span>, align: "right" as const, width: "w-12", cell: menu },
  ], [roles, data?.tiers, rerouted, state.group, policy, select, menu]);
  const label = (key: string) => (state.group !== "tier" ? say.kinds[key] ?? cap(key) : key === TIER_NONE ? say.noTier : levelLabel(key, data?.tiers));
  const grouping: ClientGrouping<AgentRow> = {
    options: [{ value: "tier", label: say.tier }, { value: "kind", label: say.owner }, { value: "scope", label: say.scope }, { value: "none", label: say.noGrouping }],
    of: (r) => { const key = agentGroupKey(state.group, r); return { key, label: label(key) }; },
    totals: (rs) => ({ requests: fmtInt(rs.reduce((a, r) => a + r.usage.requests, 0)), cost: <CostCell usd={rs.reduce((a, r) => a + r.usage.cost_usd, 0)} /> }),
  };
  const facet = (id: string, name: string, icon: LucideIcon, values: { value: string; label: string; icon?: LucideIcon }[]) => ({
    id, label: name, icon, options: facetOptions(values, result?.counts[id]), selected: state.filters[id] ?? [],
    onChange: (next: string[]) => view.go({ filters: { ...state.filters, [id]: next } }),
  });
  const sources = AGENT_SOURCES.filter((s) => (tab === "team") === !["builtin", "external"].includes(s)).map((value) => ({ value, label: SOURCE_LABEL[value] }));
  const offered = [
    facet("source", say.source, PackageOpen, sources),
    ...(tab === "team" ? [
      facet("division", say.division, Network, divisions.map((d) => ({ value: d.id, label: d.name }))),
      facet("tier", say.tier, UI_ICON.tier, opts(TIERS)),
      facet("status", say.status, UI_ICON.check, opts(STATUSES)),
      facet("update", say.update, ArrowUpCircle, [{ value: "yes", label: say.hasUpdate }, { value: "no", label: say.upToDate }]),
    ] : []),
  ];
  // A filter from an old link stays visible even where it is not offered, so the owner can clear it.
  const legacy = [facet("kind", say.owner, NAV_ICON.roles, opts(KINDS)), facet("scope", say.scope, UI_ICON.project, opts(SCOPES))].filter((f) => f.selected.length);
  const facets = [...offered, ...legacy];
  const failure = error && new Error(say.failed(error.message));
  const search = say.search;
  const layout = (to: AgentsLayout) => {
    saveLayout(to);
    setSaved(to);
    location.hash = withParams({ path: AGENTS_PATH, params }, { tab, layout: undefined, group: to === "grid" ? undefined : params.get("group") ?? undefined, page: undefined });
  };
  const sortValue = `${state.sort}:${state.dir}`;
  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      {!table && (
        <ChoiceMenu label={say.sort} showLabel icon={ArrowDownUp} value={SORTS.some((s) => s.value === sortValue) ? sortValue : "name:asc"} options={SORTS}
          onChange={(v) => { const [sort, dir] = v.split(":") as [string, "asc" | "desc"]; view.go({ sort, dir }); }} />
      )}
      <div role="group" aria-label={say.layout} className="flex rounded-md bg-foreground/[0.04] p-0.5">
        <Button size="sm" className={cn("h-7 max-sm:min-h-11", !table && SELECTED_BUTTON)} variant="ghost" aria-pressed={!table} onClick={() => layout("grid")}><LayoutGrid aria-hidden />{say.grid}</Button>
        <Button size="sm" className={cn("h-7 max-sm:min-h-11", table && SELECTED_BUTTON)} variant="ghost" aria-pressed={table} onClick={() => layout("list")}><List aria-hidden />{say.list}</Button>
      </div>
    </div>
  );
  if (table) return (
    <>
      <div className="flex justify-end">{controls}</div>
      <ClientTable label={say.agents} noun={say.noun} empty={empty} view={view} columns={columns} facets={facets} searchPlaceholder={search} grouping={grouping} result={result} summary={error ? undefined : summary}
        rowKey={(r) => r.name} rowHref={(r) => hashHref(`${AGENTS_PATH}/${encodeURIComponent(r.name)}`)} loading={loading} stale={stale} error={failure} onRetry={onRetry} />
    </>
  );
  const filtering = state.q !== "" || Object.values(state.filters).some((f) => f.length);
  return (
    <>
      <div className="flex flex-col gap-2 lg:flex-row lg:items-start">
        <div className={cn("min-w-0 flex-1", CHIPS_FADE)}><TableToolbar search={{ value: state.q, onChange: (q) => view.go({ q }), placeholder: search, label: say.searchLabel }} facets={facets} onReset={view.reset} summary={error ? undefined : summary} /></div>
        {controls}
      </div>
      {failure && !result ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl bg-card p-4 text-sm"><AgentAvatar role="error" size={64} decorative />{failure.message}<Button size="sm" variant="outline" onClick={onRetry}>{say.retry}</Button></div>
        : !result ? <Skeleton />
        : !result.total ? <div className="rounded-xl bg-card p-6 text-center text-sm text-muted-foreground">{filtering ? <NoMatchState noun={say.noun} onReset={view.reset} /> : empty}</div>
        : <section aria-label={say.agents} className={cn(GRID, "items-stretch")}>{result.page.map((r) => <div key={r.name} className="grid min-w-0">{card(r)}</div>)}</section>}
      {result && result.total > 0 && <TablePagination label={say.agents} noun={say.noun} page={state.page} pageSize={state.size} total={result.total} onPage={(page) => view.go({ page })} onPageSize={(size) => view.go({ size })} />}
    </>
  );
}
