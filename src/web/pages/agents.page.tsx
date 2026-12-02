import { useEffect, useMemo, useState } from "react";
import { Plus, ShieldCheck } from "lucide-react";
import type { PageProps } from "@/lib/page.props.ts";
import type { AgentRow, AgentsResponse, AgentUseResponse } from "../../server/agents.types.ts";
import type { TiersResponse } from "../../server/tiers.types.ts";
import { AgentBanner } from "@/components/agent.banner.tsx";
import { AgentCard } from "@/components/agent.card.tsx";
import { HireButton, hireRefOf } from "@/components/agent.hire.dialog.tsx";
import { UpstreamActions } from "@/components/agent.upstream.actions.tsx";
import { AgentForm } from "@/components/agent.form.tsx";
import { AgentFormHeader } from "@/components/agent.form.header.tsx";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { AgentsCompare } from "@/components/agents.compare.tsx";
import { AgentsHierarchy } from "@/components/agents.hierarchy.tsx";
import { AgentsInsight } from "@/components/agents.insight.tsx";
import { AgentsList, useAgentsView } from "@/components/agents.list.tsx";
import { AgentsTeamHeader, TeamEmpty } from "@/components/agents.team.header.tsx";
import { AgentsTabs } from "@/components/agents.tabs.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { SleepBannerBar } from "@/components/sleep.banner.tsx";
import { TierEditorHost } from "@/components/tier.editor.host.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { holdNotice, useNotice, useWriteMode, READ_ONLY_REASON } from "@/lib/agent.write.ts";
import { builtinInsight } from "@/lib/agents.insight.ts";
import { useBudget } from "@/lib/smart.client.ts";
import type { DivisionChoices } from "../../server/managers.types.ts";
import { AGENT_TABS, divisionsOfAgent, hiredAsMap, routedText, agentTab, MAX_COMPARE, openTab, parseCompare, tabTotals, toggleCompare, usesByAgent } from "@/lib/agents.owner.ts";
import { AGENTS_PATH, AGENTS_SPEC } from "@/lib/agents.table.ts";
import { useApi } from "@/lib/api.client.ts";
import { plural } from "@/lib/format.ts";
import { withParams } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { Tier } from "@/lib/model.tier.ts";
import { usePolicy } from "@/lib/policy.use.ts";
import { PRIVACY_HIDDEN, usePrivacy } from "@/lib/privacy.ts";
import { parseTableQuery } from "@/lib/table.query.ts";
import { TIER_LIVE_NOTE, tierSavedText } from "@/lib/tier.write.ts";
import { RolesPage } from "@/pages/roles.page.tsx";

/** Agents page: one tab per owner (your team, Claude Code, plugins and projects), never merged, plus usage by role. */
export function AgentsPage({ since, range, dataVersion, params, tiers, roles }: PageProps) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const tick = dataVersion + retry;
  const write = useWriteMode();
  const newParam = params.get("new") === "1";
  const creating = newParam && write === true;
  const [notice, setNotice] = useNotice(AGENTS_PATH, String(params));
  useEffect(() => {
    if (!newParam || write !== false) return;
    holdNotice({ tone: "info", text: `Creating agents is unavailable. ${READ_ONLY_REASON}` }, AGENTS_PATH);
    location.replace(`#${AGENTS_PATH}`);
  }, [newParam, write]);
  const { data, error, loading, stale } = useApi<AgentsResponse>("/api/agents", {}, tick);
  const use = useApi<AgentUseResponse>("/api/agent-use", {}, tick);
  const policy = usePolicy(tick).data;
  const tiersApi = useApi<TiersResponse>("/api/tiers", {}, tick);
  const privacy = usePrivacy(tick);
  const routing = useBudget().view?.smart.routing;
  const [editing, setEditing] = useState<{ tier: Tier; preselect?: string } | null>(null);
  const [tierSaved, setTierSaved] = useState<string | null>(null);
  const tab = openTab(params, data?.items ?? [], parseTableQuery(params, AGENTS_SPEC));
  const view = useAgentsView(params, tab);
  const rows = useMemo(() => data?.items.filter((r) => agentTab(r) === tab), [data, tab]);
  // Privacy mode withholds every agent outside the team: no count, rather than a false zero.
  const counts = data && Object.fromEntries(AGENT_TABS.filter((t) => t.id === "team" || (t.id !== "usage" && privacy === false)).map((t) => [t.id, data.items.filter((r) => agentTab(r) === t.id).length]));
  const uses = useMemo(() => use.data && usesByAgent(use.data.items), [use.data]);
  const usesOf = (name: string) => ({ rows: uses && (uses.get(name) ?? []), truncated: use.data?.truncated, error: use.error });
  const divisionChoices = useApi<DivisionChoices>("/api/managers/divisions", {}, tick);
  const hiredAs = useMemo(() => hiredAsMap(data?.items ?? []), [data]);
  const compare = parseCompare(params);
  const setCompare = (names: string[]) => { location.hash = withParams({ path: AGENTS_PATH, params }, { tab, compare: names.join(",") || undefined }); };
  const totals = tabTotals(rows ?? []);
  const hidden = privacy && tab !== "team";
  const about = AGENT_TABS.find((t) => t.id === tab)!;
  const summary = data && !hidden && <>{plural(totals.count, "agent")} · {plural(totals.requests, "request")} · est. <CostCell usd={totals.cost} unpriced={totals.unpriced} /> in this tab, last 30 days{data.truncated ? " · list truncated" : ""}</>;
  const empty = hidden ? PRIVACY_HIDDEN : tab === "team" ? <TeamEmpty /> : "No agents from plugins or projects yet. Add one to a project's .claude/agents folder or install a plugin that has agents.";
  const hiredRefs = new Set(data?.items.flatMap((r) => (r.hired_from ? [r.hired_from.ref] : [])));
  const card = (r: AgentRow) => {
    const ref = hireRefOf(r);
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <AgentCard row={r} etag={data!.etag} write={write === true} compared={compare.includes(r.name)} compareFull={compare.length >= MAX_COMPARE}
          onCompare={() => setCompare(toggleCompare(compare, r.name))} onNotice={setNotice} onReload={reload} routed={routedText(r, routing, data?.tiers)}
          hiredAs={hiredAs.get(r.name)} divisions={divisionsOfAgent(r, divisionChoices.data?.divisions ?? [])} />
        {write === true && ref && !hiredRefs.has(ref) && <div><HireButton row={r} ref_={ref} etag={data!.etag} onNotice={setNotice} onReload={reload} /></div>}
        {write === true && <UpstreamActions row={r} etag={data!.etag} onNotice={setNotice} onReload={reload} />}
        {r.source === "builtin" && write === true && <a href="#/divisions" className="text-xs text-muted-foreground underline">Add to a division</a>}
      </div>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {creating
        ? <AgentFormHeader backHref={`#${AGENTS_PATH}`} backLabel="Agents" title="New agent" />
        : <PageHeader title="Agents" icon={NAV_ICON.agents} description={about.about}
            actions={<>
              <a href="#/faces" className={buttonVariants({ variant: "outline" })}><NAV_ICON.faces aria-hidden />Bot faces</a>
              <a href="#/policy" className={buttonVariants({ variant: "outline" })}><ShieldCheck aria-hidden />Protection</a>
              {write === false ? <ReadOnlyBadge /> : write ? <a href="#/agents?new=1" className={buttonVariants()}><Plus aria-hidden />New agent</a> : undefined}
            </>} />}
      {!creating && <AgentsTabs tab={tab} params={params} counts={counts} />}
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {tierSaved && (
        <NoticeBar tone="success" onClose={() => setTierSaved(null)}>
          {tierSaved}<span className="mt-0.5 block text-xs opacity-80">{TIER_LIVE_NOTE}</span>
        </NoticeBar>
      )}
      {!creating && <SleepBannerBar policy={policy} readOnly={write === false} onChanged={reload} />}
      {data && <AgentBanner data={data} />}
      {editing && tiersApi.data && data && (
        <TierEditorHost
          tier={editing.tier} preselect={editing.preselect} data={tiersApi.data} items={data.items} onClose={() => setEditing(null)} onReload={reload}
          onSaved={(r) => { setEditing(null); setTierSaved(tierSavedText(r)); reload(); }}
        />
      )}
      {creating ? (data
        ? <AgentForm tiers={data.tiers} knownTools={data.known_tools} etag={data.etag} onReload={reload} icon={params.get("icon") ?? undefined} />
        : <p role="status" className="text-sm text-muted-foreground">Loading…</p>)
      : tab === "usage" ? <RolesPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} path={AGENTS_PATH} />
      : <>
          {data && <AgentsCompare names={compare} items={data.items} write={write === true} usesOf={usesOf} onRemove={(n) => setCompare(toggleCompare(compare, n))} onClear={() => setCompare([])} />}
          {tab === "team" && data && data.items.some((r) => r.kind !== "external") && <AgentsTeamHeader rows={data.items.filter((r) => r.kind !== "external")} />}
          {tab === "builtin" && data && <AgentsInsight insight={builtinInsight(data.items)} write={write === true} onNotice={setNotice} />}
          <AgentsList tab={tab} params={params} view={view} rows={rows} data={data} roles={roles} policy={policy} empty={empty} summary={summary} card={card} loading={loading} stale={stale} error={error} onRetry={reload} />
          {tab === "team" && <AgentsHierarchy items={data?.items.filter((r) => r.kind !== "external") ?? []} tiers={tiersApi.data} tiersError={tiersApi.error} onRetry={reload} write={write === true} onEdit={(tier, preselect) => setEditing({ tier, preselect })} />}
        </>}
    </div>
  );
}
