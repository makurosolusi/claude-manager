import { useEffect, useState } from "react";
import { ChartColumn } from "lucide-react";
import { SidePanel } from "@/components/side.panel.tsx";
import { CostlyTable, RolesTable } from "@/components/tasks.analytics.table.tsx";
import { cn } from "@/lib/cn.ts";
import { fetchAnalytics, whyFailed } from "@/lib/tasks.client.ts";
import { groupRoles, humanMin, summaryOf } from "@/lib/tasks.analytics.ts";
import { tokensText } from "@/lib/tasks.view.ts";
import type { TaskAnalytics } from "../../tasks/tasks.types.ts";

/** Analytics window: the last week. */
export const ANALYTICS_DAYS = 7;
const DAY_MS = 86_400_000;
/** The drawer's task tab lists this many, most work time first. */
const COSTLY_SHOWN = 20;

type Tab = "roles" | "tasks";
const TABS: readonly { id: Tab; label: string }[] = [{ id: "roles", label: "By role" }, { id: "tasks", label: "Costliest tasks" }];

/** The drawer: two tabs, roles with their models and the tasks that took the most work. */
function AnalyticsDrawer({ a, open, onClose }: { a: TaskAnalytics; open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("roles");
  const costly = [...a.tasks].sort((x, y) => (y.workMin ?? 0) - (x.workMin ?? 0)).slice(0, COSTLY_SHOWN);
  return (
    <SidePanel open={open} onClose={onClose} title={`Last ${ANALYTICS_DAYS} days`} description="Runs that ended and tasks that changed in this window.">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 sm:px-6">
        <div role="tablist" aria-label="Analytics" className="inline-flex self-start overflow-hidden rounded-md border">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} onClick={() => setTab(t.id)}
              className={cn("h-9 px-3 text-sm max-sm:min-h-11", tab === t.id ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent")}>{t.label}</button>
          ))}
        </div>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === "roles" ? <RolesTable roles={groupRoles(a.roles)} /> : <CostlyTable tasks={costly} />}
        </div>
      </div>
    </SidePanel>
  );
}

/** The analytics strip: one summary line (tasks, sent back, success, work time, tokens) and Details, which opens the tables. */
export function AnalyticsSummaryLine({ a, onDetails }: { a: TaskAnalytics; onDetails: () => void }) {
  const s = summaryOf(a);
  const parts = [
    `${s.tasks} task${s.tasks === 1 ? "" : "s"}`,
    `${s.bounces} sent back`,
    ...(s.successPct == null ? [] : [`${s.successPct}% success over ${s.runs} run${s.runs === 1 ? "" : "s"}`]),
    ...(s.workMin == null ? [] : [`${humanMin(s.workMin)} work`]),
    ...(s.tokens == null ? [] : [`${tokensText(s.tokens)} tokens`]),
  ];
  return (
    <div role="group" aria-label="Analytics" className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-1.5 text-xs">
      <ChartColumn aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="font-semibold">Last {ANALYTICS_DAYS} days</span>
      {parts.map((p) => <span key={p} className="text-muted-foreground tabular-nums">{p}</span>)}
      <button type="button" onClick={onDetails} className="ml-auto inline-flex h-7 items-center rounded-md px-2 font-medium underline-offset-2 hover:bg-accent hover:underline max-sm:min-h-11">Details</button>
    </div>
  );
}

/** Collapsed analytics above the board: a one-line summary; the tables open in a drawer, so the board stays in view. */
export function AnalyticsStrip({ project, now, rev }: { project: string | undefined; now: number; rev: number }) {
  const [a, setA] = useState<TaskAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchAnalytics(now - ANALYTICS_DAYS * DAY_MS, project).then((r) => { if (alive) { setA(r); setError(null); } }, (e: unknown) => { if (alive) setError(whyFailed(e)); });
    return () => { alive = false; };
    // `now` moves every render; the window re-reads on a project change and when the board refreshes (`rev`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, rev]);
  if (error) return <p role="alert" className="text-xs text-tone-danger-fg">Analytics unavailable: {error}</p>;
  if (!a || (a.roles.length === 0 && a.tasks.length === 0)) return null;
  return (
    <>
      <AnalyticsSummaryLine a={a} onDetails={() => setOpen(true)} />
      <AnalyticsDrawer a={a} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
