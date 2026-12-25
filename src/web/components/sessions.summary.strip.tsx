import type { ReactNode } from "react";
import { Crown, Radio } from "lucide-react";
import type { SessionsSummary } from "../../server/dashboard.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { KpiCard, type KpiDelta } from "@/components/kpi.card.tsx";
import { ProjectTag } from "@/components/session.row.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt, fmtPct, fmtUsd } from "@/lib/format.ts";
import { KPI_ICON } from "@/lib/icon.map.ts";
import { costShare, isOutlier } from "@/lib/sessions.view.ts";
import { countDelta, DELTA_MIN_BASELINE } from "@/pages/analytics.page.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    loading: "Loading summary", sessions: "Sessions", spend: "Spend (est.)", requests: "Requests", live: "Live now", recent: "Active in the last 5 minutes", idle: "Nothing running right now",
    biggest: "Biggest session", large: "Unusually large · ", ofSpend: (pct: string) => `${pct} of spend`, none: "No spend in this period yet.",
  },
  {
    loading: "Memuat ringkasan", sessions: "Session", spend: "Biaya (perkiraan)", requests: "Panggilan AI", live: "Aktif sekarang", recent: "Aktif dalam 5 menit terakhir", idle: "Tidak ada yang sedang berjalan",
    biggest: "Session terbesar", large: "Luar biasa besar · ", ofSpend: (pct) => `${pct} dari biaya`, none: "Belum ada biaya di periode ini.",
  },
);

interface Props { data: SessionsSummary | undefined; periodLabel: string; openHref: (id: string) => string }

// Phones: one swipeable row so the list starts on the first screen; sm+: a grid.
// `relative`: the cards' sr-only text is absolutely placed; without a positioned scroller it would widen the page.
const STRIP = "relative -mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-3 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-5";
const CELL = "w-40 shrink-0 snap-start sm:w-auto [&>section]:h-full";
const Cell = ({ children }: { children: ReactNode }) => <div className={CELL}>{children}</div>;

const Skel = () => <div aria-hidden className="h-[104px] animate-pulse rounded-lg border bg-muted/40" />;

/** Period strip: sessions, spend and requests with their change, live sessions now, and the biggest session with its share of spend. */
export function SessionsSummaryStrip({ data, periodLabel, openHref }: Props) {
  const t = SAY();
  if (!data) {
    return <div role="status" aria-label={t.loading} className={STRIP}>{[0, 1, 2, 3, 4].map((i) => <Cell key={i}><Skel /></Cell>)}</div>;
  }
  const { current: c, prev: p, biggest: b } = data;
  const delta = (cur: number, prev: number | undefined, min: number, label: (n: number) => string): KpiDelta | undefined =>
    prev === undefined ? undefined : { ...countDelta(cur, prev, min, label), unit: "pct", periodLabel };
  const share = b ? costShare(b.cost_usd, c.cost_usd) : 0;
  const outlier = !!b && isOutlier(b.cost_usd, c.cost_usd, c.sessions);
  return (
    <div className={STRIP}>
      <Cell><KpiCard icon={KPI_ICON.sessions} label={t.sessions} value={fmtInt(c.sessions)} delta={delta(c.sessions, p?.sessions, DELTA_MIN_BASELINE.sessions, fmtInt)} /></Cell>
      <Cell><KpiCard icon={KPI_ICON.cost} label={t.spend} value={fmtUsd(c.cost_usd)} delta={delta(c.cost_usd, p?.cost_usd, DELTA_MIN_BASELINE.cost, fmtUsd)} /></Cell>
      <Cell><KpiCard icon={KPI_ICON.requests} label={t.requests} value={fmtInt(c.requests)} delta={delta(c.requests, p?.requests, DELTA_MIN_BASELINE.requests, fmtInt)} /></Cell>
      <Cell><KpiCard icon={Radio} label={t.live} value={<span className="inline-flex items-center gap-2">{c.live > 0 && <ActMark act="think" />}{fmtInt(c.live)}</span>} hint={c.live ? t.recent : t.idle} /></Cell>
      <section className={cn("flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4 order-first w-72 shrink-0 snap-start sm:order-none sm:w-auto sm:col-span-2 lg:col-span-1", outlier && "border-tone-warning-border")}>
        <h2 className="flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground"><Crown aria-hidden className="size-4" />{t.biggest}</h2>
        {b ? (
          <>
            <a href={openHref(b.id)} className="min-w-0 truncate text-sm font-medium outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" title={b.title ?? b.id}>{b.title ?? b.id}</a>
            <div className="flex items-baseline justify-between gap-2">
              <span className={cn("text-xl font-semibold tabular-nums", outlier && TONE_CLASSES.warning.text)}>{fmtUsd(b.cost_usd)}</span>
              <span className={cn("text-xs tabular-nums", outlier ? TONE_CLASSES.warning.text : "text-muted-foreground")}>{outlier && t.large}{t.ofSpend(fmtPct(share))}</span>
            </div>
            <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-muted">
              <span className={cn("block h-full rounded-full", outlier ? TONE_CLASSES.warning.dot : "bg-foreground/60")} style={{ width: `${share * 100}%` }} />
            </span>
            {b.project_cwd && <span className="flex"><ProjectTag cwd={b.project_cwd} /></span>}
          </>
        ) : <p className="text-sm text-muted-foreground">{t.none}</p>}
      </section>
    </div>
  );
}
