import { useState, type ReactNode } from "react";
import type { PageProps } from "@/lib/page.props.ts";
import { OverviewEmpty, OverviewFailed } from "@/components/overview.empty.tsx";
import { useLeftover } from "@/components/overview.processes.tsx";
import { UsageAdvice, UsageVerdict } from "@/components/usage.answer.tsx";
import { BUDGET_ROUTE } from "@/lib/budget.model.ts";
import { useBudget, useBudgetCtl } from "@/lib/smart.client.ts";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { causeText, suggestions } from "@/lib/usage.verdict.ts";
import { SleepBanner } from "@/components/sleep.banner.tsx";
import { ModelMark } from "@/components/model.badge.tsx";
import { NAV_ICON, KPI_ICON } from "@/lib/icon.map.ts";
import { cacheLevel } from "@/lib/status.level.ts";
import type { Overview, Page, ProjectRow, SessionRow, Totals } from "../../server/dashboard.types.ts";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { Coins, FolderGit2, MessagesSquare, SlidersHorizontal } from "lucide-react";
import { ReroutedLink } from "@/components/reroute.badge.tsx";
import { StatStrip, type KpiDelta } from "@/components/kpi.card.tsx";
import { DataTable, type Column } from "@/components/data.table.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { SessionCell } from "@/components/session.cell.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { CostChart, CostLegend, limitFits, pivotCostByDay } from "@/components/cost.chart.tsx";
import { localDate } from "../../config/config.smart.ts";
import { ShareBar } from "@/components/share.bar.tsx";
import { TierTable } from "@/components/tier.table.tsx";
import { TeamSpendPanel } from "@/components/team.spend.tsx";
import type { TeamSpendResponse } from "../../server/team.spend.api.ts";
import { SpeechUsagePanel } from "@/components/speech.usage.tsx";
import type { SpeechUsage } from "../../speech/speech.types.ts";
import { cn } from "@/lib/cn.ts";
import { useApi } from "@/lib/api.client.ts";
import { cacheHitRate, fmtDelta, fmtInt, fmtPct, fmtProject, fmtUsd, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { DEFAULT_RANGE, sinceFor } from "@/lib/range.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { costByTier } from "@/lib/tier.cost.ts";
import { words } from "../../lang/lang.ts";

/** Rows in the Top projects / Top sessions lists. */
export const TOP_N = 5;
const SAY = words(
  {
    period: { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", all: "All time" },
    allProjects: (period: string) => `${period} · all projects`, title: "Usage", viewAll: "View all →", project: "Project", cost: "Cost (est.)", share: "Share", session: "Session",
    last: "Last active", unpriced: (n: number) => `${plural(n, "request")} unpriced`, requests: "Requests", sessions: "Sessions", cacheRate: "Cache hit rate",
    perDay: "Cost per day (est.)", topProjects: "Top projects", topSessions: "Top sessions", byTier: "Cost by tier", totals: "Totals for this period",
  },
  {
    period: { "24h": "24 jam terakhir", "7d": "7 hari terakhir", "30d": "30 hari terakhir", "90d": "90 hari terakhir", all: "Sepanjang waktu" },
    allProjects: (period) => `${period} · semua proyek`, title: "Usage", viewAll: "Lihat semua →", project: "Proyek", cost: "Biaya (perkiraan)", share: "Porsi", session: "Session",
    last: "Terakhir aktif", unpriced: (n) => `${fmtInt(n)} panggilan AI belum ada harganya`, requests: "Panggilan AI", sessions: "Session", cacheRate: "Tingkat cache hit",
    perDay: "Biaya per hari (perkiraan)", topProjects: "Proyek teratas", topSessions: "Session teratas", byTier: "Biaya per tingkat", totals: "Total periode ini",
  },
);

/** One KPI's change: % (or pt) when meaningful, otherwise the previous value, or "new" when the previous period was empty. */
export interface DeltaResult { value: number | null; prevLabel?: string; trend?: "up" | "down"; isNew?: boolean }
type Kpis = Record<"cost" | "requests" | "sessions" | "cacheHit", DeltaResult>;

/** Below this previous-period value a % is noise, so the absolute previous value is shown instead. */
export const DELTA_MIN_BASELINE = { cost: 1, requests: 50, sessions: 5 } as const;
/** A change beyond this percentage is shown as the previous value instead. */
export const DELTA_MAX_PCT = 500;

export function countDelta(cur: number, prev: number, min: number, label: (n: number) => string): DeltaResult {
  if (prev === 0) return { value: null, isNew: cur > 0 };
  const pct = fmtDelta(cur, prev);
  if (prev < min || pct === null || Math.abs(pct) > DELTA_MAX_PCT) return { value: null, prevLabel: label(prev), trend: cur >= prev ? "up" : "down" };
  return { value: pct };
}

/** Change vs the previous period per KPI: % for cost/requests/sessions (previous value when the base is tiny), percentage points for cache hit; null without a baseline. */
export function overviewDeltas(cur: Totals, prev: Totals | null): Kpis | null {
  if (!prev) return null;
  const hasPrompt = prev.input + prev.cache_read + prev.cache_write > 0;
  return {
    cost: countDelta(cur.cost_usd, prev.cost_usd, DELTA_MIN_BASELINE.cost, fmtUsd),
    requests: countDelta(cur.requests, prev.requests, DELTA_MIN_BASELINE.requests, fmtInt),
    sessions: countDelta(cur.sessions, prev.sessions, DELTA_MIN_BASELINE.sessions, fmtInt),
    cacheHit: { value: hasPrompt ? (cacheHitRate(cur) - cacheHitRate(prev)) * 100 : null },
  };
}

export const ViewAll = ({ href }: { href: string }) => (
  <a href={href} className="inline-flex items-center max-sm:min-h-11 rounded-sm text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{SAY().viewAll}</a>
);
const Skeleton = ({ className }: { className: string }) => <div aria-hidden className={`animate-pulse rounded-sm bg-muted ${className}`} />;

/** `#/analytics`: today's verdict and the main cause, 4 KPIs with deltas, what is worth doing, stacked daily cost by model family, spend by team, top projects/sessions, cost by tier. */
export function AnalyticsPage({ since, range, dataVersion, tiers }: PageProps) {
  const [retry, setRetry] = useState(0);
  const now = useNow(SECOND_TICK_MS);
  const tick = dataVersion + retry;
  const onRetry = () => setRetry((n) => n + 1);
  const ov = useApi<Overview>("/api/overview", { since, range }, tick);
  const projects = useApi<Page<ProjectRow>>("/api/projects", { since, range, pageSize: TOP_N }, tick);
  const sessions = useApi<Page<SessionRow>>("/api/sessions", { since, range, sort: "cost", dir: "desc", pageSize: TOP_N }, tick);
  const teams = useApi<TeamSpendResponse>("/api/usage/teams", { since }, tick);
  const speech = useApi<SpeechUsage>("/api/usage/speech", { since }, tick);
  // An empty range only means "no usage at all" once the all-time totals are empty too; probe them just then.
  const emptyRange = ov.data?.total.requests === 0;
  const allTime = useApi<Overview>(emptyRange && range !== "all" ? "/api/overview" : null, { since: sinceFor("all"), range: "all" }, tick);
  const stale = ov.stale || projects.stale || sessions.stale || teams.stale;
  const rangeParam = range === DEFAULT_RANGE ? undefined : range;
  const budget = useBudget();
  const ctl = useBudgetCtl(budget);
  const readOnly = useWriteStatus().status !== "write";
  const leftover = useLeftover(tick);
  const t = SAY();
  const period = range === "all" ? t.period.all : t.allProjects(t.period[range]);
  const header = <PageHeader icon={NAV_ICON.overview} title={t.title} description={
    <UsageVerdict view={budget.view} error={budget.error} onRetry={budget.reload} ctl={ctl} readOnly={readOnly} cause={teams.stale ? "" : causeText(teams.data, range)} loading={period} />
  } />;

  if (ov.error && !ov.data) return <OverviewFailed header={header} message={ov.error.message} onRetry={onRetry} />;
  const d = ov.data;
  if (d && d.total.requests === 0) return <OverviewEmpty header={header} tick={tick} noUsageAtAll={range === "all" || allTime.data?.total.requests === 0} />;

  const deltas = d ? overviewDeltas(d.total, d.prev) : null;
  const delta = (r: DeltaResult | undefined, unit: KpiDelta["unit"]): KpiDelta | undefined => (r ? { ...r, unit, periodLabel: range } : undefined);
  const kpi = (value: ReactNode) => (d ? value : <span aria-hidden className="inline-block h-5 w-24 animate-pulse rounded-sm bg-muted" />);
  const today = localDate(new Date());
  const startDay = range === "all" ? (d?.byDayModel.reduce((m, r) => (r.day < m ? r.day : m), today) ?? today) : localDate(new Date(since));
  const chart = d ? pivotCostByDay(d.byDayModel, startDay, today) : undefined;
  const totalCost = d?.total.cost_usd ?? 0;
  const limits = budget.view?.settings;
  const advice = d && chart ? suggestions({
    budget: limits, rows: d.byDayModel, days: chart.points.length, teams: teams.data, leftover, budgetHref: hashHref(BUDGET_ROUTE, {}),
    agentHref: (agent) => hashHref(`/agents/${encodeURIComponent(agent)}`, {}),
  }) : [];
  const dailyLimit = limits?.enabled && limits.dailyUsd > 0 ? limits.dailyUsd : undefined;
  // Colour only when the rate needs attention; a good one stays neutral.
  const cache = d ? cacheLevel(cacheHitRate(d.total)) : undefined;
  const projectCols: Column<ProjectRow>[] = [
    { id: "project", header: t.project, cell: (r) => <span className="font-mono text-xs" title={r.project}>{fmtProject(r.project)}</span> },
    { id: "cost", header: t.cost, align: "right", width: "w-24", cell: (r) => <CostCell usd={r.cost_usd} unpriced={r.unpriced} /> },
    {
      id: "share", header: <span className="sr-only">{t.share}</span>, width: "w-28",
      cell: (r) => <ShareBar share={totalCost ? r.cost_usd / totalCost : 0} />,
    },
  ];
  const sessionCols: Column<SessionRow>[] = [
    { id: "session", header: t.session, cell: (r) => (
        <span className="flex min-w-0 items-center gap-2">
          {r.model && <ModelMark model={r.model} className="size-3.5" />}
          <span className="min-w-0 flex-1"><SessionCell id={r.id} title={r.title} projectCwd={r.project_cwd} lastTs={r.last_ts} now={now} /></span>
        </span>
      ),
    },
    { id: "cost", header: t.cost, align: "right", width: "w-24", cell: (r) => <CostCell usd={r.cost_usd} unpriced={r.unpriced} /> },
    { id: "last", header: t.last, align: "right", width: "w-24", hideBelow: "sm", cell: (r) => <RelativeTime iso={r.last_ts} /> },
  ];

  return (
    <>
      {header}
      <SleepBanner tick={tick} />
      <div aria-busy={stale || undefined} className={cn("flex flex-col gap-6 transition-opacity", stale && "opacity-60")}>
      <StatStrip label={t.totals} items={[
        { icon: KPI_ICON.cost, label: t.cost, value: kpi(fmtUsd(totalCost)), delta: delta(deltas?.cost, "pct"), hint: d?.total.unpriced ? t.unpriced(d.total.unpriced) : undefined },
        { icon: KPI_ICON.requests, label: t.requests, value: kpi(fmtInt(d?.total.requests ?? 0)), delta: delta(deltas?.requests, "pct"), extra: d && d.total.rerouted > 0 ? <span className="text-xs text-fg-subtle"><ReroutedLink count={d.total.rerouted} href={hashHref("/sessions", { range: rangeParam })} /></span> : undefined },
        { icon: KPI_ICON.sessions, label: t.sessions, value: kpi(fmtInt(d?.total.sessions ?? 0)), delta: delta(deltas?.sessions, "pct") },
        { icon: KPI_ICON.cache, tone: cache === "success" ? undefined : cache, label: t.cacheRate, value: kpi(d ? fmtPct(cacheHitRate(d.total)) : ""), delta: delta(deltas?.cacheHit, "pt") },
      ]} />
      <UsageAdvice items={advice} />
      <Panel icon={Coins} title={t.perDay}action={chart && <CostLegend series={chart.series} limitUsd={dailyLimit} limitAbove={!!dailyLimit && !limitFits(chart.series, chart.points, dailyLimit)} />}>
        {chart ? <CostChart series={chart.series} points={chart.points} models={chart.models} today={today} limitUsd={dailyLimit} /> : <Skeleton className="h-56 w-full" />}
      </Panel>
      <TeamSpendPanel data={teams.data} loading={teams.loading} error={teams.error} range={rangeParam} />
      <SpeechUsagePanel data={speech.data} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel icon={FolderGit2} title={t.topProjects}action={<ViewAll href={hashHref("/projects", { range: rangeParam })} />}>
          <DataTable label={t.topProjects} rows={projects.data?.items} columns={projectCols} rowKey={(r) => r.project} rowHref={(r) => hashHref("/sessions", { project: r.project, range: rangeParam })} loading={projects.loading} error={projects.error} onRetry={onRetry} skeletonRows={TOP_N} />
        </Panel>
        <Panel icon={MessagesSquare} title={t.topSessions}action={<ViewAll href={hashHref("/sessions", { sort: "cost", dir: "desc", range: rangeParam })} />}>
          <DataTable label={t.topSessions} rows={sessions.data?.items} columns={sessionCols} rowKey={(r) => r.id} rowHref={(r) => `#/sessions/${r.id}`} loading={sessions.loading} error={sessions.error} onRetry={onRetry} skeletonRows={TOP_N} />
        </Panel>
      </div>
      <Panel icon={SlidersHorizontal} title={t.byTier}>
        <TierTable rows={d ? costByTier(d.byModel, tiers) : undefined} tiers={tiers} loading={ov.loading} />
      </Panel>
      </div>
    </>
  );
}
