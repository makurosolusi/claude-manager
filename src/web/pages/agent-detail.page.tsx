import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { PageProps } from "@/lib/page.props.ts";
import type { AgentDetail, AgentsResponse } from "../../server/agents.types.ts";
import { AgentActions } from "@/components/agent.actions.tsx";
import { AgentForm } from "@/components/agent.form.tsx";
import { AgentFormHeader } from "@/components/agent.form.header.tsx";
import { AgentNotice } from "@/components/agent.notice.tsx";
import { PermissionError, ReadOnlyBadge } from "@/components/agent.readonly.tsx";
import { AgentHero } from "@/components/agent.hero.tsx";
import { DefaultBanner, UpstreamBanner } from "@/components/agent.default.banner.tsx";
import { JobPanel } from "@/components/agent.job.panel.tsx";
import { PromptPanel } from "@/components/agent.prompt.panel.tsx";
import { UsedByPanel } from "@/components/agent.usedby.tsx";
import { FilesPanel, ModelPanel, OwnerPanel, ToolsPanel, UsagePanel, WarningsPanel } from "@/components/agent.panels.tsx";
import { PermissionsPanel } from "@/components/agent.permissions.tsx";
import { SleepBanner } from "@/components/sleep.banner.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getJson, isNotFound, useApi } from "@/lib/api.client.ts";
import { AGENT_LIVE_NOTE } from "@/lib/agent.copy.ts";
import { holdNotice, nextFrozen, useNotice, type Notice, useWriteStatus, READ_ONLY_REASON, type WriteStatus } from "@/lib/agent.write.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";
import { UI_ICON } from "@/lib/icon.map.ts";

const BACK = `#${AGENTS_PATH}`;

const BackLink = () => <a href={BACK} className="inline-flex w-fit items-center gap-1 text-sm max-sm:min-h-11 text-muted-foreground hover:text-foreground"><UI_ICON.back aria-hidden className="size-4" />Agents</a>;

function Skeleton() {
  return (
    <div aria-busy role="status" aria-label="Loading agent" className="flex flex-col gap-4">
      <div className="h-7 w-1/3 animate-pulse rounded-sm bg-muted" />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="h-96 animate-pulse rounded-lg bg-muted" />
        <div className="flex flex-col gap-4">{[0, 1, 2].map((i) => <div key={i} className="h-28 animate-pulse rounded-lg bg-muted" />)}</div>
      </div>
    </div>
  );
}

function Failure({ name, error, onRetry }: { name: string; error: Error; onRetry: () => void }) {
  if (isNotFound(error)) {
    return <p className="p-6 text-center text-sm text-muted-foreground">Agent "{name}" not found. <a href={BACK} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Back to agents</a></p>;
  }
  return (
    <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/50 p-3 text-sm">
      <TriangleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
      <span className="min-w-0 break-words">Couldn't load this agent. {error.message}</span>
      <Button size="xs" variant="outline" onClick={onRetry}>Retry</Button>
    </div>
  );
}

interface BodyProps extends Pick<PageProps, "tiers" | "roles"> {
  /** Refresh tick (`dataVersion + retry`) for the policy-backed panel. */
  tick: number;
  agent: AgentDetail;
  /** Edit permission: `write` shows actions, `read-only` the badge, `error` a Retry; `loading` shows nothing. */
  write: WriteStatus;
  onRetryWrite: () => void;
  onNotice: (n: Notice) => void;
  onReload: () => void;
  /** Replaces the detail grid while editing. */
  form?: React.ReactNode;
  actions?: React.ReactNode;
  /** The success notice already carries the live-pickup note; do not repeat it in the footer. */
  hideLiveNote?: boolean;
}

function Body({ tick, agent, tiers, roles, write, onRetryWrite, onNotice, onReload, form, actions, hideLiveNote }: BodyProps) {
  return (
    <>
      {!form && <AgentHero agent={agent} roles={roles} actions={agent.kind !== "external" ? (write === "write" ? actions : write === "read-only" ? <ReadOnlyBadge /> : write === "error" ? <PermissionError onRetry={onRetryWrite} /> : null) : null} />}
      {!form && <UpstreamBanner agent={agent} write={write === "write"} onNotice={onNotice} onReload={onReload} />}
      {!form && <DefaultBanner agent={agent} write={write === "write"} onNotice={onNotice} onReload={onReload} />}
      {form ?? <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-4 max-lg:contents lg:[&>*]:min-w-0">
          <JobPanel name={agent.name} kind={agent.kind} />
          <div className="min-w-0 max-lg:order-2"><PromptPanel agent={agent} /></div>
        </div>
        <div className="flex min-w-0 flex-col gap-4 max-lg:contents [&>*]:min-w-0">
          <div className="max-lg:order-3 flex flex-col gap-4"><WarningsPanel warnings={agent.warnings} /><OwnerPanel agent={agent} write={write === "write"} /><ModelPanel agent={agent} tiers={tiers} /><ToolsPanel agent={agent} /><PermissionsPanel agent={agent} tick={tick} /></div>
          <div className="max-lg:order-4 flex flex-col gap-4"><FilesPanel agent={agent} /><UsagePanel agent={agent} /><UsedByPanel name={agent.name} requests={agent.usage.requests} tick={tick} /></div>
        </div>
      </div>}
      {!hideLiveNote && <p className="text-xs text-fg-subtle">{AGENT_LIVE_NOTE}</p>}
    </>
  );
}

/** One agent: title row, system prompt, model, tools, files, 30-day usage and warnings; Edit, Disable/Enable and Delete unless read-only. */
export function AgentDetailPage({ name, dataVersion, params, tiers, roles }: PageProps & { name: string }) {
  const [retry, setRetry] = useState(0);
  const reload = () => setRetry((n) => n + 1);
  const { status: write, retry: retryWrite } = useWriteStatus();
  const path = `${AGENTS_PATH}/${encodeURIComponent(name)}`;
  const editParam = params.get("edit") === "1";
  const [notice, setNotice] = useNotice(path, `${path}?${params}`);
  const apiPath = `/api/agents/${encodeURIComponent(name)}`;
  const { data, error } = useApi<AgentDetail>(apiPath, {}, dataVersion + retry);
  const editing = editParam && write === "write" && !!data && data.kind !== "external";
  const list = useApi<AgentsResponse>(editing ? "/api/agents" : null, {}, dataVersion + retry);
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
    holdNotice({ tone: "info", text: `Editing is unavailable. ${READ_ONLY_REASON}` }, path);
    location.replace(`#${path}`);
  }, [editParam, write, path]);
  const form = editing && frozen ? (list.data
    ? <AgentForm key={formKey} agent={frozen} tiers={list.data.tiers} knownTools={list.data.known_tools} etag={frozen.etag} onReload={restart} icon={params.get("icon") ?? undefined} />
    : <Skeleton />) : undefined;
  return (
    <div className="flex flex-col gap-4">
      {form ? <AgentFormHeader backHref={`#${path}`} backLabel={name} title={`Edit ${name}`} /> : <BackLink />}
      {!form && <SleepBanner tick={dataVersion + retry} />}
      <AgentNotice notice={notice} onClose={() => setNotice(null)} />
      {!data && error ? <Failure name={name} error={error} onRetry={reload} />
        : !data ? <Skeleton /> : <Body tick={dataVersion + retry} agent={data} tiers={tiers} roles={roles} write={write} onRetryWrite={retryWrite} onNotice={setNotice} onReload={reload} form={form} hideLiveNote={!!notice?.live} actions={<AgentActions agent={data} onNotice={setNotice} onReload={reload} />} />}
    </div>
  );
}
