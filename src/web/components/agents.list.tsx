import { useMemo, type ReactNode } from "react";
import { LayoutGrid, Table2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { AgentRow, AgentsResponse } from "../../server/agents.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { AGENT_HIDEABLE, agentColumns } from "@/components/agents.columns.tsx";
import { ClientTable, NoMatchState, type ClientGrouping } from "@/components/client.table.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { TablePagination } from "@/components/table.pagination.tsx";
import { TableToolbar } from "@/components/table.toolbar.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { AGENT_TABS, type AgentTab } from "@/lib/agents.owner.ts";
import { AGENTS_DEFAULT_GROUP, AGENTS_PATH, AGENTS_SPEC, TIER_NONE, TIER_PINNED, agentGroupKey, agentTableOptions, levelLabel, orderByGroup, runCards } from "@/lib/agents.table.ts";
import type { RoleMeta } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { NAV_ICON, TIER_ICON, UI_ICON } from "@/lib/icon.map.ts";
import type { TierKey } from "@/lib/model.tier.ts";
import { runClientTable } from "@/lib/table.client.ts";
import { NO_GROUP, patchTable, tableParams, type TableState } from "@/lib/table.query.ts";
import { facetOptions, useTableView, type TableView } from "@/lib/use.table.view.ts";

/** Card grid: one column on phones, as many 280 px columns as fit above. */
const GRID = "grid gap-4 grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(280px,1fr))]";
const cap = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
const KIND_LABEL: Record<string, string> = { preset: "claude-manager", custom: "Yours", external: "Other owner" };
const KINDS = ["preset", "custom", "external"], TIERS = ["think", "work", "basic", TIER_PINNED, TIER_NONE];
const SCOPES = ["user", "project", "both", "none"], STATUSES = ["enabled", "disabled"];
const opts = (vs: string[]) => vs.map((value) => ({ value, label: KIND_LABEL[value] ?? (value === TIER_PINNED ? "Pinned" : value === "enabled" ? "On" : value === "disabled" ? "Off" : cap(value)), icon: Object.hasOwn(TIER_ICON, value) ? TIER_ICON[value as TierKey] : undefined }));

/** The list as cards or (with `layout=table`, or an old link that names a group) as the table. */
export const isTableLayout = (params: URLSearchParams): boolean => (params.has("layout") ? params.get("layout") === "table" : params.has("group"));

/** View whose default group is the level: the URL carries `group` only when it differs, so "No grouping" is written out as `group=none`. */
export function useAgentsView(params: URLSearchParams, tab: AgentTab): TableView {
  const base = useTableView({ id: "agents", path: AGENTS_PATH, params, spec: AGENTS_SPEC, hideable: AGENT_HIDEABLE });
  const state: TableState = { ...base.state, group: params.has("group") ? base.state.group : AGENTS_DEFAULT_GROUP };
  const go = (patch: Partial<TableState>) => {
    const next = patchTable(state, patch);
    location.hash = withParams({ path: AGENTS_PATH, params }, { ...tableParams(next, AGENTS_SPEC), tab, layout: isTableLayout(params) ? "table" : undefined, group: next.group === AGENTS_DEFAULT_GROUP ? undefined : next.group });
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
  roles?: readonly RoleMeta[];
  policy?: PolicyResponse;
  empty: ReactNode;
  summary: ReactNode;
  card: (r: AgentRow) => ReactNode;
  loading: boolean; stale?: boolean; error?: Error;
  onRetry: () => void;
}

/** One tab's agents with search and filters, as cards or as a table. */
export function AgentsList({ tab, params, view, rows, data, roles, policy, empty, summary, card, loading, stale, error, onRetry }: Props) {
  const { state } = view;
  const table = isTableLayout(params);
  const noun = AGENT_TABS.find((t) => t.id === tab)!.noun;
  const result = useMemo(() => {
    if (!rows) return undefined;
    const r = table ? runClientTable(rows, state, agentTableOptions) : runCards(rows, state);
    return { ...r, filtered: orderByGroup(r.filtered, state.group) };
  }, [rows, table, JSON.stringify(state)]);
  const rerouted = !!rows?.some((r) => (r.usage.rerouted_pct ?? 0) > 0);
  const columns = useMemo(() => agentColumns(roles, data?.tiers, rerouted, state.group !== "tier", policy), [roles, data?.tiers, rerouted, state.group, policy]);
  const label = (key: string) => (state.group !== "tier" ? KIND_LABEL[key] ?? cap(key) : key === TIER_NONE ? "No tier" : levelLabel(key, data?.tiers));
  const grouping: ClientGrouping<AgentRow> = {
    options: [{ value: "tier", label: "Tier" }, { value: "kind", label: "Owner" }, { value: "scope", label: "Scope" }, { value: NO_GROUP, label: "No grouping" }],
    of: (r) => { const key = agentGroupKey(state.group, r); return { key, label: label(key) }; },
    totals: (rs) => ({ requests: fmtInt(rs.reduce((a, r) => a + r.usage.requests, 0)), cost: <CostCell usd={rs.reduce((a, r) => a + r.usage.cost_usd, 0)} /> }),
  };
  const facet = (id: string, name: string, icon: LucideIcon, values: string[]) => ({
    id, label: name, icon, options: facetOptions(opts(values), result?.counts[id]), selected: state.filters[id] ?? [],
    onChange: (next: string[]) => view.go({ filters: { ...state.filters, [id]: next } }),
  });
  // A filter from an old link stays visible even in a tab where it is not offered, so the owner can clear it.
  const all = [facet("kind", "Owner", NAV_ICON.roles, KINDS), facet("tier", "Tier", UI_ICON.tier, TIERS), facet("scope", "Scope", UI_ICON.project, SCOPES), facet("status", "Status", UI_ICON.check, STATUSES)];
  const facets = all.filter((f) => tab === "team" || f.selected.length);
  const failure = error && new Error(`Couldn't load agents. ${error.message}`);
  const search = "Search name, description or tool…";
  const layout = (to: "cards" | "table") => { location.hash = withParams({ path: AGENTS_PATH, params }, { tab, layout: to, page: undefined }); };
  const toggle = (
    <div role="group" aria-label="Layout" className="flex gap-2 self-start">
      <Button size="sm" className="max-sm:min-h-11" variant={table ? "ghost" : "secondary"} aria-pressed={!table} onClick={() => layout("cards")}><LayoutGrid aria-hidden />Cards</Button>
      <Button size="sm" className="max-sm:min-h-11" variant={table ? "secondary" : "ghost"} aria-pressed={table} onClick={() => layout("table")}><Table2 aria-hidden />Table</Button>
    </div>
  );
  if (table) return (
    <>
      {toggle}
      <ClientTable label="Agents" noun="agents" empty={empty} view={view} columns={columns} facets={facets} searchPlaceholder={search} grouping={grouping} result={result} summary={error ? undefined : summary}
        rowKey={(r) => r.name} rowHref={(r) => hashHref(`${AGENTS_PATH}/${encodeURIComponent(r.name)}`)} loading={loading} stale={stale} error={failure} onRetry={onRetry} />
    </>
  );
  const filtering = state.q !== "" || Object.values(state.filters).some((f) => f.length);
  return (
    <>
      {toggle}
      <TableToolbar search={{ value: state.q, onChange: (q) => view.go({ q }), placeholder: search, label: "Search agents" }} facets={facets} onReset={view.reset} summary={error ? undefined : summary} />
      {failure && !result ? <div role="alert" className="flex flex-wrap items-center gap-3 text-sm"><AgentAvatar role="error" size={64} decorative />{failure.message}<Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={onRetry}>Try again</Button></div>
        : !result ? <div role="status" aria-busy="true" aria-label="Loading agents" className={GRID}>{[0, 1, 2].map((i) => <div key={i} className="flex h-48 gap-3 rounded-lg border p-4"><div className="size-16 shrink-0 rounded-full bg-muted motion-safe:animate-pulse sm:size-24" /><div className="flex flex-1 flex-col gap-2"><div className="h-5 w-1/2 rounded bg-muted motion-safe:animate-pulse" /><div className="h-4 w-3/4 rounded bg-muted motion-safe:animate-pulse" /><div className="h-4 w-2/3 rounded bg-muted motion-safe:animate-pulse" /></div></div>)}</div>
        : !result.total ? <div className="p-6 text-center text-sm text-muted-foreground">{filtering ? <NoMatchState noun="agents" onReset={view.reset} /> : empty}</div>
        : <section aria-label={noun} className={cn(GRID, "items-stretch")}>{result.page.map((r) => <div key={r.name} className="grid min-w-0">{card(r)}</div>)}</section>}
      {result && result.total > 0 && <TablePagination label="Agents" noun="agents" page={state.page} pageSize={state.size} total={result.total} onPage={(page) => view.go({ page })} onPageSize={(size) => view.go({ size })} />}
    </>
  );
}
