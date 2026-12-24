import { useEffect, useMemo, useState } from "react";
import { Pencil, TriangleAlert } from "lucide-react";
import type { PageProps } from "@/lib/page.props.ts";
import type { AgentDetail, AgentsResponse } from "../../server/agents.types.ts";
import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import type { InstalledResponse } from "../../server/market.types.ts";
import { AgentForm } from "@/components/agent.form.tsx";
import { AgentFormHeader } from "@/components/agent.form.header.tsx";
import { AgentMenu } from "@/components/agent.menu.tsx";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { backToList, useAgentOps, type AgentOps } from "@/components/agent.ops.tsx";
import { AboutPanel, AgentDetailTabs, AgentDivisionsPanel } from "@/components/agent.overview.panels.tsx";
import { PermissionError, ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { AgentHero } from "@/components/agent.hero.tsx";
import { DefaultBanner, UpstreamBanner } from "@/components/agent.default.banner.tsx";
import { JobPanel } from "@/components/agent.job.panel.tsx";
import { PromptPanel } from "@/components/agent.prompt.panel.tsx";
import { DangerPanel, SourcePanel } from "@/components/agent.source.panel.tsx";
import { UsedByPanel } from "@/components/agent.usedby.tsx";
import { FilesPanel, ModelPanel, OwnerPanel, ToolsPanel, UsagePanel, WarningsPanel } from "@/components/agent.panels.tsx";
import { PermissionsPanel } from "@/components/agent.permissions.tsx";
import { ManagerProfile } from "@/components/managers.profile.tsx";
import { PublishControl } from "@/components/market.publish.button.tsx";
import { SleepBanner } from "@/components/sleep.banner.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { getJson, isNotFound, useApi } from "@/lib/api.client.ts";
import { agentLiveNote } from "@/lib/agent.copy.ts";
import { holdNotice, nextFrozen, useNotice, type Notice, useWriteStatus, readOnlyReason, type WriteStatus } from "@/lib/agent.write.ts";
import { DETAIL_TABS, detailTab, marketByName, type DetailTab, type MarketByName } from "@/lib/agents.facets.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    agents: "Agents", loading: "Loading agent", notFound: (name: string) => `Agent "${name}" not found.`, back: "Back to agents",
    failed: (why: string) => `Couldn't load this agent. ${why}`, retry: "Retry", edit: "Edit", editTitle: (name: string) => `Edit ${name}`,
    noEdit: (why: string) => `Editing is unavailable. ${why}`, region: (tab: DetailTab, name: string) => `${tab} of ${name}`,
  },
  {
    agents: "Agent", loading: "Memuat agent", notFound: (name) => `Agent "${name}" tidak ditemukan.`, back: "Kembali ke daftar agent",
    failed: (why) => `Agent ini tidak bisa dimuat. ${why}`, retry: "Coba lagi", edit: "Ubah", editTitle: (name) => `Ubah ${name}`,
    noEdit: (why) => `Tidak bisa diubah sekarang. ${why}`, region: (tab, name) => `${DETAIL_TABS.find((t) => t.id === tab)?.label ?? tab} ${name}`,
  },
);

const BACK = `#${AGENTS_PATH}`;

const BackLink = () => <a href={BACK} className="inline-flex w-fit items-center gap-1 text-sm max-sm:min-h-11 text-muted-foreground hover:text-foreground"><UI_ICON.back aria-hidden className="size-4" />{SAY().agents}</a>;

function Skeleton() {
  return (
    <div aria-busy role="status" aria-label={SAY().loading} className="flex flex-col gap-4">
      <div className="flex items-center gap-4 rounded-xl border p-4"><div className="size-14 shrink-0 animate-pulse rounded-full bg-muted sm:size-24" /><div className="flex flex-1 flex-col gap-2"><div className="h-7 w-1/3 animate-pulse rounded-sm bg-muted" /><div className="h-4 w-1/2 animate-pulse rounded-sm bg-muted" /></div></div>
      <div className="h-11 animate-pulse rounded-sm bg-muted" />
      <div className="grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-36 animate-pulse rounded-lg bg-muted" />)}</div>
    </div>
  );
}

function Failure({ name, error, onRetry }: { name: string; error: Error; onRetry: () => void }) {
  const t = SAY();
  if (isNotFound(error)) {
    return <p className="p-6 text-center text-sm text-muted-foreground">{t.notFound(name)} <a href={BACK} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{t.back}</a></p>;
  }
  return (
    <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/50 p-3 text-sm">
      <TriangleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
      <span className="min-w-0 break-words">{t.failed(error.message)}</span>
      <Button size="xs" variant="outline" onClick={onRetry}>{t.retry}</Button>
    </div>
  );
}

/** The division whose manager `name` is, when the agent API has no such agent (404); undefined for a real agent or any other name. */
export function managerProfileTeam(name: string, data: AgentDetail | undefined, error: Error | undefined, teams: readonly DivisionView[] | undefined): DivisionView | undefined {
  if (data || !error || !isNotFound(error)) return undefined;
  return teams?.find((d) => d.agent === name && !d.implicit);
}

/** Tabs that have nothing for this agent: built-ins and plugin agents have no prompt to show and nothing to remove. */
export const hiddenTabs = (a: Pick<AgentDetail, "kind" | "source" | "prompt">): DetailTab[] => (a.kind === "external" && a.source === "builtin" ? ["prompt"] : []);

interface BodyProps extends Pick<PageProps, "tiers" | "roles"> {
  /** Refresh tick (`dataVersion + retry`) for the policy-backed panels. */
  tick: number;
  agent: AgentDetail;
  tab: DetailTab;
  write: boolean;
  market: MarketByName;
  divisions: { data?: DivisionsResponse; error?: Error };
  ops: AgentOps;
}

/** The open tab's panels. */
export function AgentTabBody({ tick, agent, tab, tiers, write, market, divisions, ops }: BodyProps) {
  const two = "grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0";
  switch (tab) {
    case "prompt": return <PromptPanel agent={agent} />;
    case "tools": return <div className={two}><ToolsPanel agent={agent} /><PermissionsPanel agent={agent} tick={tick} /></div>;
    case "model": return <div className={two}><ModelPanel agent={agent} tiers={tiers} /></div>;
    case "source": return <div className={two}><SourcePanel agent={agent} market={market} /><div className="flex flex-col gap-4"><OwnerPanel agent={agent} write={write} /><FilesPanel agent={agent} /></div></div>;
    case "usage": return <div className={two}><UsagePanel agent={agent} /><UsedByPanel name={agent.name} requests={agent.usage.requests} tick={tick} /></div>;
    case "danger": return <DangerPanel agent={agent} write={write} ops={ops} />;
    default: return (
      <div className={two}>
        <div className="flex flex-col gap-4"><WarningsPanel warnings={agent.warnings} /><AboutPanel agent={agent} /><JobPanel name={agent.name} kind={agent.kind} /></div>
        <div className="flex flex-col gap-4"><AgentDivisionsPanel agent={agent} divisions={divisions.data?.items} error={divisions.error} write={write} ops={ops} /><UsedByPanel name={agent.name} requests={agent.usage.requests} tick={tick} /></div>
      </div>
    );
  }
}

function HeaderActions({ agent, write, onRetryWrite, market, ops }: { agent: AgentDetail; write: WriteStatus; onRetryWrite: () => void; market: MarketByName; ops: AgentOps }) {
  return (
    <>
      {write === "write" && agent.kind !== "external" && <a href={`#${AGENTS_PATH}/${encodeURIComponent(agent.name)}?edit=1`} className={`${buttonVariants()} max-sm:flex-1`}><Pencil aria-hidden />{SAY().edit}<span className="sr-only"> {agent.name}</span></a>}
      {write === "read-only" && agent.kind !== "external" && <ReadOnlyBadge />}
      {write === "error" && <PermissionError onRetry={onRetryWrite} />}
      {agent.kind === "custom" && !agent.hired_from && <PublishControl target={{ kind: "agent", local: agent.name }} write={write === "write"} />}
      <AgentMenu row={agent} write={write === "write"} ops={ops} market={market} here />
    </>
  );
}

/** One agent: sticky header with Edit and "⋯", then tabs (overview, prompt, tools, model, source, usage, danger zone) kept in `?tab=`. */
export function AgentDetailPage({ name, dataVersion, params, tiers, roles }: PageProps & { name: string }) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const tick = dataVersion + retry;
  const { status: write, retry: retryWrite } = useWriteStatus();
  const path = `${AGENTS_PATH}/${encodeURIComponent(name)}`;
  const editParam = params.get("edit") === "1";
  const [notice, setNotice] = useNotice(path, `${path}?${params}`);
  const apiPath = `/api/agents/${encodeURIComponent(name)}`;
  const { data, error } = useApi<AgentDetail>(apiPath, {}, tick);
  const editing = editParam && write === "write" && !!data && data.kind !== "external";
  // The pool list and market only serve a real agent: a division manager's profile (404 here) never fetches them.
  const list = useApi<AgentsResponse>(data ? "/api/agents" : null, {}, tick);
  const divisions = useApi<DivisionsResponse>("/api/divisions", {}, tick);
  const marketApi = useApi<InstalledResponse>(data ? "/api/market/installed" : null, {}, tick);
  const market = useMemo(() => marketByName(marketApi.data?.items), [marketApi.data]);
  const taken = useMemo(() => new Set(list.data?.items.map((r) => r.name)), [list.data]);
  const { ops, dialogs } = useAgentOps({ etag: data?.etag, taken, market, onNotice: setNotice, onReload: reload, onRemoved: backToList });
  // The form works from a snapshot taken when editing starts: sync ticks keep refreshing `data`, but the etag and the
  // starting values must not follow, or a change made elsewhere would never answer 412.
  const [frozen, setFrozen] = useState<AgentDetail | null>(null);
  const [formKey, setFormKey] = useState(0);
  useEffect(() => { setFrozen((f) => nextFrozen(f, editing, data)); }, [editing, data, frozen]);
  // Reload (412 banner): fetch the newest detail now and restart the form from it.
  const restart = () => {
    reload();
    getJson<AgentDetail>(apiPath).then(setFrozen, (e: unknown) => { console.warn("agent reload failed", e); setFrozen(null); }).finally(() => setFormKey((n) => n + 1));
  };
  useEffect(() => {
    if (!editParam || write !== "read-only") return;
    holdNotice({ tone: "info", text: SAY().noEdit(readOnlyReason()) }, path);
    location.replace(`#${path}`);
  }, [editParam, write, path]);
  const form = editing && frozen ? (list.data
    ? <AgentForm key={formKey} agent={frozen} tiers={list.data.tiers} knownTools={list.data.known_tools} etag={frozen.etag} onReload={restart} icon={params.get("icon") ?? undefined} />
    : <Skeleton />) : undefined;
  const tab = detailTab(params);
  const onNotice = (n: Notice) => setNotice(n);
  // A division's manager (`<id>-manager`) is no pool agent: it gets its own read-only profile instead of "Agent not found".
  // A real agent of that name (the API answers) wins.
  const managerTeam = managerProfileTeam(name, data, error, divisions.data?.items);
  if (managerTeam) return <ManagerProfile team={managerTeam} teams={divisions.data!.items} tick={tick} />;
  return (
    <div className="flex flex-col gap-4">
      {form ? <AgentFormHeader backHref={`#${path}`} backLabel={name} title={SAY().editTitle(name)} /> : <BackLink />}
      {!form && <SleepBanner tick={tick} />}
      <AgentNotice notice={notice} onClose={() => setNotice(null)} toast={!form} />
      {!data && error && (divisions.data || divisions.error || !isNotFound(error)) ? <Failure name={name} error={error} onRetry={reload} />
        : !data ? <Skeleton />
        : form ?? <>
          <AgentHero agent={data} roles={roles} actions={<HeaderActions agent={data} write={write} onRetryWrite={retryWrite} market={market} ops={ops} />} />
          <UpstreamBanner agent={data} write={write === "write"} onNotice={onNotice} onReload={reload} />
          <DefaultBanner agent={data} write={write === "write"} onNotice={onNotice} onReload={reload} />
          <AgentDetailTabs name={data.name} tab={tab} hide={hiddenTabs(data)} />
          <div role="region" aria-label={SAY().region(tab, data.name)}><AgentTabBody tick={tick} agent={data} tab={tab} tiers={tiers} roles={roles} write={write === "write"} market={market} divisions={divisions} ops={ops} /></div>
          {!notice?.live && <p className="text-xs text-fg-subtle">{agentLiveNote()}</p>}
        </>}
      {dialogs}
    </div>
  );
}
