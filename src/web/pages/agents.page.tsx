import { useCallback, useEffect, useMemo, useState } from "react";
import type { PageProps } from "@/lib/page.props.ts";
import type { AgentRow, AgentsResponse, AgentUseResponse } from "../../server/agents.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import type { InstalledResponse } from "../../server/market.types.ts";
import type { TiersResponse } from "../../server/tiers.types.ts";
import { AgentBanner } from "@/components/agent.banner.tsx";
import { AgentCard } from "@/components/agent.card.tsx";
import { HireButton, hireRefOf } from "@/components/agent.hire.dialog.tsx";
import { AgentMenu } from "@/components/agent.menu.tsx";
import { useAgentOps } from "@/components/agent.ops.tsx";
import { AgentForm } from "@/components/agent.form.tsx";
import { AgentFormHeader } from "@/components/agent.form.header.tsx";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { AgentsBulkBar } from "@/components/agents.bulk.bar.tsx";
import { AgentsCompare } from "@/components/agents.compare.tsx";
import { AgentsInsight } from "@/components/agents.insight.tsx";
import { AgentsList, useAgentsView } from "@/components/agents.list.tsx";
import { AgentsTeamHeader, TeamEmpty } from "@/components/agents.team.header.tsx";
import { AgentsAddMenu, AgentsTabs } from "@/components/agents.tabs.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { SleepBannerBar } from "@/components/sleep.banner.tsx";
import { holdNotice, useNotice, useWriteMode, readOnlyReason } from "@/lib/agent.write.ts";
import { divisionIdsOf, marketByName, runAgents, type AgentsCtx } from "@/lib/agents.facets.ts";
import { AGENTS_CHANGED_EVENT } from "@/lib/agentfile.drop.ts";
import { useLiveBots } from "@/lib/agents.live.ts";
import { builtinInsight } from "@/lib/agents.insight.ts";
import { useBudget } from "@/lib/smart.client.ts";
import { AGENT_TABS, hiredAsMap, routedText, MAX_COMPARE, openTab, parseCompare, poolRows, tabRows, tabTotals, teamFacts, teamNames, toggleCompare, usesByAgent } from "@/lib/agents.owner.ts";
import { AGENTS_PATH, AGENTS_SPEC } from "@/lib/agents.table.ts";
import { TIER_LIST } from "@/lib/agents.hierarchy.ts";
import { useApi } from "@/lib/api.client.ts";
import { personaFor } from "@/lib/bot.persona.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { usePolicy } from "@/lib/policy.use.ts";
import { privacyHidden, usePrivacy } from "@/lib/privacy.ts";
import { parseTableQuery } from "@/lib/table.query.ts";
import { RolesPage } from "@/pages/roles.page.tsx";

const NO_MARKET: InstalledResponse = { items: [], etag: "" };

const SAY = words(
  {
    tierModels: (line: string) => `Tier models: ${line} — `, modelsLink: "Settings › Models",
    noCreate: (why: string) => `Creating agents is unavailable. ${why}`,
    onTeam: (n: number) => `${n} on your team`, workedWeek: (n: number) => (n ? `${n} worked this week` : "none worked this week"),
    topCost: (name: string) => `${name} cost the most: est.`, inMonth: "in 30 days", requestCount: (n: number) => plural(n, "request"),
    est: "est.", inTab: "in this tab, last 30 days", truncated: " · list truncated",
    nothingNew: "Nothing new to hire here. Install a plugin that has agents, add one to a project's", folder: "folder, or", browse: "browse the market",
    select: (name: string) => `Select ${name}`, agents: "Agents", newAgent: "New agent", loading: "Loading…",
  },
  {
    tierModels: (line) => `Model per tier: ${line} — `, modelsLink: "Settings › Models",
    noCreate: (why) => `Membuat agent sedang tidak bisa. ${why}`,
    onTeam: (n) => `${fmtInt(n)} di tim Anda`, workedWeek: (n) => (n ? `${fmtInt(n)} bekerja minggu ini` : "belum ada yang bekerja minggu ini"),
    topCost: (name) => `Paling mahal: ${name}, perkiraan`, inMonth: "dalam 30 hari", requestCount: (n) => `${fmtInt(n)} permintaan`,
    est: "perkiraan", inTab: "di tab ini, 30 hari terakhir", truncated: " · list dipotong",
    nothingNew: "Belum ada yang baru untuk direkrut di sini. Pasang plugin yang punya agent, tambahkan agent ke folder", folder: "milik proyek, atau", browse: "lihat Market",
    select: (name) => `Pilih ${name}`, agents: "Agents", newAgent: "Agent baru", loading: "Memuat…",
  },
);

/** One line under the team: the model behind each tier, linking to Settings › Models where they change. */
export function TierModelsLink({ tiers }: { tiers: TiersResponse | undefined }) {
  const line = TIER_LIST.map((t) => `${t[0]!.toUpperCase()}${t.slice(1)} ${tiers?.tiers.find((s) => s.tier === t)?.model ?? "…"}`).join(" · ");
  return (
    <p className="text-sm text-muted-foreground">
      {SAY().tierModels(line)}
      <a href="#/settings/models" className="inline-flex min-h-11 items-center underline underline-offset-2 sm:min-h-0">{SAY().modelsLink}</a>
    </p>
  );
}

/** The header sentence of My team: how many, how many worked lately, who cost the most. */
export function TeamSentence({ rows, now }: { rows: readonly AgentRow[]; now: number }) {
  const t = SAY();
  const { total, week, top } = teamFacts(rows, now);
  return (
    <>
      {t.onTeam(total)}, {t.workedWeek(week)}.
      {top && <> {t.topCost(personaFor(top.name, top.kind).nickname)} <CostCell usd={top.usage.cost_usd} unpriced={top.usage.unpriced} /> {t.inMonth}.</>}
    </>
  );
}

/** Agents page: your team (presets, yours, hired), what is available to hire or add, and usage by role. */
export function AgentsPage({ since, range, dataVersion, params, tiers, roles }: PageProps) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  // The install dialog is mounted in the app shell; it announces what it changed.
  useEffect(() => {
    window.addEventListener(AGENTS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(AGENTS_CHANGED_EVENT, reload);
  }, []);
  const tick = dataVersion + retry;
  const write = useWriteMode();
  const newParam = params.get("new") === "1";
  const creating = newParam && write === true;
  const [notice, setNotice] = useNotice(AGENTS_PATH, String(params));
  useEffect(() => { if (newParam && write === false) { holdNotice({ tone: "info", text: SAY().noCreate(readOnlyReason()) }, AGENTS_PATH); location.replace(`#${AGENTS_PATH}`); } }, [newParam, write]);
  const { data, error, loading, stale } = useApi<AgentsResponse>("/api/agents", {}, tick);
  const use = useApi<AgentUseResponse>("/api/agent-use", {}, tick);
  const policy = usePolicy(tick).data;
  const tiersApi = useApi<TiersResponse>("/api/tiers", {}, tick);
  const divisionsApi = useApi<DivisionsResponse>("/api/divisions", {}, tick);
  const marketApi = useApi<InstalledResponse>("/api/market/installed", {}, tick);
  const live = useLiveBots(useApi<ManagersList>("/api/managers", {}, tick).data?.managers);
  const privacy = usePrivacy(tick);
  const routing = useBudget().view?.smart.routing;
  const [selected, setSelected] = useState<string[]>([]);
  const divisions = useMemo(() => divisionsApi.data?.items ?? [], [divisionsApi.data]);
  const onTeam = useMemo(() => teamNames(divisions), [divisions]);
  // Tabs follow the rosters, so the list waits for both answers.
  const items = divisionsApi.data && data?.items;
  const tab = openTab(params, items ?? [], parseTableQuery(params, AGENTS_SPEC), onTeam);
  useEffect(() => setSelected([]), [tab]);
  const view = useAgentsView(params, tab);
  const hiredAs = useMemo(() => hiredAsMap(data?.items ?? []), [data]);
  const rows = useMemo(() => (items && tab !== "usage" ? tabRows(items, tab, onTeam, hiredAs, privacy) : undefined), [items, tab, hiredAs, onTeam, privacy]);
  const team = items && tabRows(items, "team", onTeam, hiredAs, privacy);
  const counts = items && team && { team: team.length, available: tabRows(items, "available", onTeam, hiredAs, privacy).length };
  const pool = useMemo(() => poolRows(data?.items ?? []), [data]);
  const uses = useMemo(() => use.data && usesByAgent(use.data.items), [use.data]);
  const usesOf = (name: string) => ({ rows: uses && (uses.get(name) ?? []), truncated: use.data?.truncated, error: use.error });
  const market = useMemo(() => marketByName((marketApi.data ?? NO_MARKET).items), [marketApi.data]);
  const ctx: AgentsCtx = useMemo(() => ({ market, divisions }), [market, divisions]);
  const taken = useMemo(() => new Set(data?.items.map((r) => r.name)), [data]);
  const { ops, dialogs } = useAgentOps({ etag: data?.etag, taken, market, onNotice: setNotice, onReload: () => { setSelected([]); reload(); } });
  const compare = parseCompare(params);
  const setCompare = (names: string[]) => { location.hash = withParams({ path: AGENTS_PATH, params }, { tab, compare: names.join(",") || undefined }); };
  const totals = tabTotals(rows ?? []);
  const say = SAY();
  const summary = data && <>{say.requestCount(totals.requests)} · {say.est} <CostCell usd={totals.cost} unpriced={totals.unpriced} /> {say.inTab}{data.truncated ? say.truncated : ""}</>;
  const empty = tab === "team" ? <TeamEmpty /> : privacy !== false ? privacyHidden() : <>{say.nothingNew} <code className="font-mono">.claude/agents</code> {say.folder} <a href="#/market" className="underline underline-offset-2">{say.browse}</a>.</>;
  const shown = useMemo(() => (rows ? runAgents(rows, { ...view.state, page: 1, size: Number.MAX_SAFE_INTEGER }, ctx, false).filtered : []), [rows, JSON.stringify(view.state), ctx]);
  const selectable = tab === "team" && write === true;
  const pick = (name: string, on: boolean) => setSelected((s) => (on ? [...s, name] : s.filter((n) => n !== name)));
  const divisionsOf = (name: string) => divisionIdsOf(name, divisions).map((id) => divisions.find((d) => d.id === id)!);
  const compareOf = (r: AgentRow) => ({ on: compare.includes(r.name), full: compare.length >= MAX_COMPARE, toggle: () => setCompare(toggleCompare(compare, r.name)) });
  const card = (r: AgentRow) => {
    const ref = hireRefOf(r);
    return (
      <AgentCard row={r} write={write === true} ops={ops} market={market} compare={compareOf(r)} divisions={divisionsOf(r.name)}
        selected={selected.includes(r.name)} onSelect={selectable ? (on) => pick(r.name, on) : undefined} selecting={selected.length > 0} routed={routedText(r, routing, data?.tiers)} hiredAs={hiredAs.get(r.name)} live={live.get(r.name)}
        action={write === true && ref && data ? <HireButton row={r} ref_={ref} etag={data.etag} onNotice={setNotice} onReload={reload} /> : undefined} />
    );
  };
  const select = useCallback((r: AgentRow) => <input type="checkbox" className="size-4" checked={selected.includes(r.name)} onChange={(e) => pick(r.name, e.target.checked)} aria-label={SAY().select(r.name)} />, [selected]);
  const menu = (r: AgentRow) => <AgentMenu row={r} write={write === true} ops={ops} market={market} compare={compareOf(r)} />;
  const hireHref = hashHref(AGENTS_PATH, { tab: "available", source: "external" });

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {creating
        ? <AgentFormHeader backHref={`#${AGENTS_PATH}`} backLabel={say.agents} title={say.newAgent} creating />
        : <PageHeader title={say.agents} icon={NAV_ICON.agents}
            description={tab === "team" && team?.length ? <TeamSentence rows={team} now={Date.now()} /> : AGENT_TABS.find((x) => x.id === tab)!.about}
            actions={<>
              {write === false && <ReadOnlyBadge />}
              <AgentsAddMenu write={write === true} hireHref={hireHref} />
            </>} />}
      {!creating && <AgentsTabs tab={tab} params={params} counts={counts} />}
      <AgentNotice notice={notice} onClose={() => setNotice(null)} toast />
      {!creating && <SleepBannerBar policy={policy} readOnly={write === false} onChanged={reload} />}
      {data && <AgentBanner data={data} />}
      {creating ? (data
        ? <AgentForm tiers={data.tiers} knownTools={data.known_tools} etag={data.etag} onReload={reload} icon={params.get("icon") ?? undefined} />
        : <p role="status" className="text-sm text-muted-foreground">{say.loading}</p>)
      : tab === "usage" ? <RolesPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} path={AGENTS_PATH} />
      : <>
          {data && <AgentsCompare names={compare} items={data.items} write={write === true} usesOf={usesOf} onRemove={(n) => setCompare(toggleCompare(compare, n))} onClear={() => setCompare([])} />}
          {tab === "team" && pool.length > 0 && <AgentsTeamHeader rows={pool} divisions={divisions} live={live} />}
          {tab === "available" && data && <AgentsInsight insight={builtinInsight(data.items)} write={write === true} onNotice={setNotice} />}
          <AgentsBulkBar rows={data?.items.filter((r) => selected.includes(r.name)) ?? []} shown={shown} ops={ops} onSelect={setSelected} />
          <AgentsList tab={tab} params={params} view={view} rows={rows} data={data} ctx={ctx} divisions={divisions} roles={roles} policy={policy} empty={empty} summary={summary}
            card={card} select={selectable ? select : undefined} menu={menu} loading={loading || divisionsApi.loading} stale={stale} error={error ?? divisionsApi.error} onRetry={reload} />
          {tab === "team" && <TierModelsLink tiers={tiersApi.data} />}
        </>}
      {dialogs}
    </div>
  );
}
