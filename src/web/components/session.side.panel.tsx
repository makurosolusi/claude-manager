import { useState } from "react";
import { Archive, Copy, Maximize2, MessageSquareShare, TriangleAlert, Wrench, type LucideIcon } from "lucide-react";
import type { SessionListRow } from "../../server/dashboard.types.ts";
import type { RequestsResponse, SessionDetailFull } from "../../server/session.detail.types.ts";
import { Sheet } from "@/components/job.sheet.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { ToolsPanel } from "@/components/session.panels.tsx";
import { detailHref, type SessionActions } from "@/components/session.row.actions.tsx";
import { ProjectTag, StatusDot, TeamFaces } from "@/components/session.row.tsx";
import { AgentsCost, ModelMix, RequestTimeline, Section, TokenBreakdown } from "@/components/session.side.sections.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { isNotFound, useApi } from "@/lib/api.client.ts";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { KPI_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { fmtSpan } from "@/lib/sessions.day.ts";
import { useNow } from "@/lib/now.ts";
import { chatName } from "@/lib/plain.names.ts";

/** Requests the panel's timeline loads; the full page pages through the rest. */
const TIMELINE_ROWS = 40;

interface Props {
  id: string | undefined;
  /** The list row of `id` when it is on screen: its derived title shows at once. */
  row?: SessionListRow;
  tick: number;
  canWrite: boolean;
  actions: SessionActions;
  onArchive: (id: string) => void;
  onClose: () => void;
}

const Stat = ({ label, icon: Icon, children }: { label: string; icon: LucideIcon; children: React.ReactNode }) => (
  <div className="flex flex-col gap-0.5 rounded-md bg-foreground/[0.04] px-3 py-2">
    <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground"><Icon aria-hidden className="size-3.5 shrink-0" />{label}</span>
    <span className="text-sm font-semibold tabular-nums">{children}</span>
  </div>
);

/** Right side panel of one session (deep-linked as `open=<id>`): actions, key numbers, timeline, agents, model mix, tokens and tools. */
export function SessionSidePanel({ id, row, tick, canWrite, actions, onArchive, onClose }: Props) {
  const now = useNow();
  const [retry, setRetry] = useState(0);
  const base = id ? `/api/sessions/${encodeURIComponent(id)}` : null;
  const detail = useApi<SessionDetailFull>(base, {}, tick + retry);
  const reqs = useApi<RequestsResponse>(base && `${base}/requests`, { sort: "ts", dir: "asc", pageSize: TIMELINE_ROWS }, tick + retry);
  const s = detail.data?.session;
  const title = id ? chatName(row?.title ?? s?.title, row?.last_ts ?? s?.last_ts) : "";
  const cwd = row?.project_cwd ?? s?.project_cwd ?? null;
  return (
    <Sheet open={!!id} title={title} onClose={onClose}>
      {detail.error && !detail.data ? (
        <div role="alert" className="m-4 flex items-center gap-2 rounded-md bg-tone-danger-bg p-3 text-sm sm:m-6">
          <TriangleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
          <span className="min-w-0 flex-1 break-words">{isNotFound(detail.error) ? "This session no longer exists." : `Couldn't load this chat. ${detail.error.message}`}</span>
          {!isNotFound(detail.error) && <Button size="xs" variant="outline" onClick={() => setRetry((n) => n + 1)}>Retry</Button>}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 sm:px-6">
            {canWrite && row && <Button size="sm" disabled={actions.busy !== null} onClick={() => void actions.resume(row)}><MessageSquareShare aria-hidden />Continue in Workspace</Button>}
            {id && <a href={detailHref(id)} className={buttonVariants({ size: "sm", variant: "outline" })}><Maximize2 aria-hidden />View full page</a>}
            {canWrite && id && !row?.archived && <Button size="sm" variant="ghost" onClick={() => onArchive(id)}><Archive aria-hidden />Archive</Button>}
            {id && <Button size="sm" variant="ghost" title={id} onClick={() => void actions.copy(id)}><Copy aria-hidden />Copy id</Button>}
          </div>
          {actions.notice}
          <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4 sm:px-6">
            {!s ? <div role="status" aria-label="Loading session" className="flex flex-col gap-3">{[0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-md bg-muted" />)}</div> : (
              <>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
                  <StatusDot lastTs={s.last_ts} now={now} />
                  {cwd && <ProjectTag cwd={cwd} />}
                  {row && <TeamFaces r={row} />}
                  <span>Started {fmtTime(s.first_ts, now)} · {fmtSpan(s.first_ts, s.last_ts)}</span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Stat label="Cost (est.)" icon={KPI_ICON.cost}><CostCell usd={s.cost_usd} unpriced={s.unpriced} /></Stat>
                  <Stat label="Requests" icon={KPI_ICON.requests}>{fmtInt(s.requests)}</Stat>
                  <Stat label="Agents" icon={KPI_ICON.agents}>{fmtInt(s.agents)}</Stat>
                  <Stat label="Compactions" icon={UI_ICON.compaction}>{fmtInt(detail.data!.compactions)}</Stat>
                </div>
                <AgentsCost agents={detail.data!.agents} />
                <div className="grid gap-6 sm:grid-cols-2"><ModelMix models={detail.data!.models} /><TokenBreakdown s={s} /></div>
                <RequestTimeline rows={reqs.data?.items} total={reqs.data?.total ?? 0} error={reqs.error} />
                <Section title="Tools and files" icon={Wrench}>
                  <ToolsPanel tools={detail.data!.tools} />
                  <p className="text-xs text-fg-subtle">File paths are not recorded for analytics. Open the session in Workspace to see its changes.</p>
                </Section>
              </>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
