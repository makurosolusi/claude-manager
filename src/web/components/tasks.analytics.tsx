import { useEffect, useState } from "react";
import { ChartColumn } from "lucide-react";
import { SidePanel } from "@/components/side.panel.tsx";
import { CostlyTable, RolesTable } from "@/components/tasks.analytics.table.tsx";
import { cn } from "@/lib/cn.ts";
import { useHeld } from "@/lib/held.use.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { fetchAnalytics, whyFailed } from "@/lib/tasks.client.ts";
import { groupRoles, humanMin, mostBounced, passedText, summaryOf } from "@/lib/tasks.analytics.ts";
import { tokensText } from "@/lib/tasks.view.ts";
import { taskRef, type TaskAnalytics } from "../../tasks/tasks.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

/** Analytics window: the last week. */
export const ANALYTICS_DAYS = 7;
const DAY_MS = 86_400_000;
/** The drawer's task tab lists this many, most work time first. */
const COSTLY_SHOWN = 20;

type Tab = "roles" | "tasks";
const TABS: readonly Tab[] = ["roles", "tasks"];

const SAY = words(
  {
    tab: { roles: "By role", tasks: "Costliest tasks" }, window: (d: number) => `Last ${d} days`, described: "Runs that ended and tasks that changed in this window.", analytics: "Analytics",
    tasks: (n: number) => `${n} task${n === 1 ? "" : "s"}`, showList: "Show these tasks as a list", back: (n: number) => `Not right yet: ${n}`,
    openWorst: (ref: string, n: number) => `Open ${ref}, not right yet ${n} time${n === 1 ? "" : "s"}`, byRole: "Show the runs by role", work: (t: string) => `${t} work`, tokens: (t: string) => `${t} tokens`,
    details: "Details", unavailable: (why: string) => `Analytics unavailable: ${why}`,
  },
  {
    tab: { roles: "By role", tasks: "Costliest tasks" }, window: (d) => `${fmtInt(d)} hari terakhir`, described: "Run yang selesai dan tugas yang berubah dalam rentang ini.", analytics: "Analitik",
    tasks: (n) => `${fmtInt(n)} tugas`, showList: "Tampilkan tugas-tugas ini sebagai list", back: (n) => `Belum beres: ${fmtInt(n)}`,
    openWorst: (ref, n) => `Buka ${ref}, ${fmtInt(n)} kali belum beres`, byRole: "Tampilkan run per peran", work: (t) => `${t} kerja`, tokens: (t) => `${t} token`,
    details: "Rincian", unavailable: (why) => `Analitik tidak tersedia: ${why}`,
  },
);

/** The drawer: two tabs, roles with their models and the tasks that took the most work. */
function AnalyticsDrawer({ a, open, onClose }: { a: TaskAnalytics; open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("roles");
  const costly = [...a.tasks].sort((x, y) => (y.workMin ?? 0) - (x.workMin ?? 0)).slice(0, COSTLY_SHOWN);
  const say = SAY();
  return (
    <SidePanel open={open} onClose={onClose} title={say.window(ANALYTICS_DAYS)} description={say.described}>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 sm:px-6">
        <div role="tablist" aria-label={say.analytics}className="inline-flex self-start overflow-hidden rounded-md bg-foreground/[0.04]">
          {TABS.map((t) => (
            <button key={t} type="button" role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls={`panel-${t}`} onClick={() => setTab(t)}
              className={cn("h-9 px-3 text-sm max-sm:min-h-11", tab === t ? cn(SELECTED_FILL, "font-medium") : "text-muted-foreground hover:bg-accent")}>{say.tab[t]}</button>
          ))}
        </div>
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === "roles" ? <RolesTable roles={groupRoles(a.roles)} /> : <CostlyTable tasks={costly} />}
        </div>
      </div>
    </SidePanel>
  );
}

/** Where the strip's numbers lead: the list view of the tasks, and one task's drawer. Absent: plain text. */
export interface AnalyticsLinks { list: string; task: (id: number) => string }

/** The analytics strip: one summary line (tasks, not right yet, success, work time, tokens) and Details, which opens the tables. */
export function AnalyticsSummaryLine({ a, onDetails, links }: { a: TaskAnalytics; onDetails: () => void; links?: AnalyticsLinks }) {
  const s = summaryOf(a);
  const worst = mostBounced(a);
  const t = SAY();
  const parts: { text: string; href?: string; label?: string; onClick?: () => void }[] = [
    { text: t.tasks(s.tasks), href: links?.list, label: t.showList },
    { text: t.back(s.bounces), href: worst && links ? links.task(worst.id) : undefined, label: worst ? t.openWorst(taskRef(worst.id), worst.bounces) : undefined },
    ...(s.successPct == null ? [] : [{ text: passedText(s.successPct, s.runs), onClick: links ? onDetails : undefined, label: t.byRole }]),
    ...(s.workMin == null ? [] : [{ text: t.work(humanMin(s.workMin)) }]),
    ...(s.tokens == null ? [] : [{ text: t.tokens(tokensText(s.tokens)) }]),
  ];
  const linkCls = "inline-flex items-center text-muted-foreground tabular-nums underline-offset-2 hover:text-foreground hover:underline focus-ring max-sm:min-h-11";
  return (
    <div role="group" aria-label={t.analytics}className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-foreground/[0.04] px-3 py-1.5 text-xs">
      <ChartColumn aria-hidden className="size-3.5 text-muted-foreground" />
      <span className="font-semibold">{t.window(ANALYTICS_DAYS)}</span>
      {parts.map((p) => p.href ? <a key={p.text} href={p.href} aria-label={p.label} className={linkCls}>{p.text}</a>
        : p.onClick ? <button key={p.text} type="button" onClick={p.onClick} aria-label={p.label} className={linkCls}>{p.text}</button>
        : <span key={p.text} className="text-muted-foreground tabular-nums">{p.text}</span>)}
      <button type="button" onClick={onDetails} className="ml-auto inline-flex h-7 items-center rounded-md px-2 font-medium underline-offset-2 hover:bg-accent hover:underline max-sm:min-h-11">{t.details}</button>
    </div>
  );
}

/** Collapsed analytics above the board: a one-line summary; the tables open in a drawer, so the board stays in view. */
export function AnalyticsStrip({ project, visible, now, rev, links }: { project: string | undefined; visible?: boolean; now: number; rev: number; links?: AnalyticsLinks }) {
  const { data: a, hold } = useHeld<TaskAnalytics>(`/api/tasks/analytics?k=${encodeURIComponent(JSON.stringify([project ?? null, !!visible]))}`);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchAnalytics(now - ANALYTICS_DAYS * DAY_MS, project, visible).then((r) => { if (alive) { hold(r); setError(null); } }, (e: unknown) => { if (alive) setError(whyFailed(e)); });
    return () => { alive = false; };
    // `now` moves every render; the window re-reads on a project change and when the board refreshes (`rev`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, visible, rev]);
  if (error && !a) return <p role="alert" className="text-xs text-tone-danger-fg">{SAY().unavailable(error)}</p>;
  if (!a || (a.roles.length === 0 && a.tasks.length === 0)) return null;
  return (
    <>
      <AnalyticsSummaryLine a={a} onDetails={() => setOpen(true)} links={links} />
      <AnalyticsDrawer a={a} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
