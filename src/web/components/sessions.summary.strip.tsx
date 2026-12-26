import { Crown, Radio } from "lucide-react";
import type { SessionsSummary } from "../../server/dashboard.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { StatStrip, type KpiDelta } from "@/components/kpi.card.tsx";
import { ProjectTag } from "@/components/session.row.tsx";
import { fmtInt, fmtPct, fmtUsd } from "@/lib/format.ts";
import { KPI_ICON } from "@/lib/icon.map.ts";
import { costShare, isOutlier } from "@/lib/sessions.view.ts";
import { countDelta, DELTA_MIN_BASELINE } from "@/pages/analytics.page.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    loading: "Loading summary", summary: "Totals for this period", sessions: "Sessions", spend: "Spend (est.)", requests: "Requests", live: "Live now", recent: "Active in the last 5 minutes", idle: "Nothing running right now",
    biggest: "Biggest session", untitled: "Untitled chat", large: "Unusually large · ", ofSpend: (pct: string) => `${pct} of spend`, none: "No spend in this period yet.", nothing: "Nothing ran in this period.",
  },
  {
    loading: "Memuat ringkasan", summary: "Total periode ini", sessions: "Session", spend: "Biaya (perkiraan)", requests: "Panggilan AI", live: "Aktif sekarang", recent: "Aktif dalam 5 menit terakhir", idle: "Tidak ada yang sedang berjalan",
    biggest: "Session terbesar", untitled: "Chat tanpa judul", large: "Luar biasa besar · ", ofSpend: (pct) => `${pct} dari biaya`, none: "Belum ada biaya di periode ini.", nothing: "Tidak ada yang berjalan di periode ini.",
  },
);

interface Props { data: SessionsSummary | undefined; periodLabel: string; openHref: (id: string) => string }

/** Period strip: sessions, spend and requests with their change, live sessions now, and the biggest session with its share of spend. */
export function SessionsSummaryStrip({ data, periodLabel, openHref }: Props) {
  const t = SAY();
  if (!data) return <div role="status" aria-label={t.loading} className="h-24 animate-pulse rounded-lg border bg-muted/40" />;
  const { current: c, prev: p, biggest: b } = data;
  const delta = (cur: number, prev: number | undefined, min: number, label: (n: number) => string): KpiDelta | undefined =>
    prev === undefined ? undefined : { ...countDelta(cur, prev, min, label), unit: "pct", periodLabel };
  const share = b ? costShare(b.cost_usd, c.cost_usd) : 0;
  const outlier = !!b && isOutlier(b.cost_usd, c.cost_usd, c.sessions);
  // A drop to zero is news, so the tiles stay when the period before had something.
  const nothing = !b && !c.sessions && !c.cost_usd && !c.requests && !c.live && !p?.sessions && !p?.cost_usd && !p?.requests;
  return (
    <StatStrip label={t.summary} empty={nothing ? t.nothing : undefined} items={[
      { icon: KPI_ICON.sessions, label: t.sessions, value: fmtInt(c.sessions), delta: delta(c.sessions, p?.sessions, DELTA_MIN_BASELINE.sessions, fmtInt) },
      { icon: KPI_ICON.cost, label: t.spend, value: fmtUsd(c.cost_usd), delta: delta(c.cost_usd, p?.cost_usd, DELTA_MIN_BASELINE.cost, fmtUsd) },
      { icon: KPI_ICON.requests, label: t.requests, value: fmtInt(c.requests), delta: delta(c.requests, p?.requests, DELTA_MIN_BASELINE.requests, fmtInt) },
      { icon: Radio, label: t.live, value: <span className="inline-flex items-center gap-2">{c.live > 0 && <ActMark act="think" />}{fmtInt(c.live)}</span>, hint: c.live ? t.recent : t.idle },
      b ? {
        icon: Crown, label: t.biggest, lead: true, href: openHref(b.id), title: b.title ?? b.id,
        value: fmtUsd(b.cost_usd), tone: outlier ? "warning" : undefined, hint: b.title ?? t.untitled, meter: share * 100,
        extra: (
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="tabular-nums">{outlier && t.large}{t.ofSpend(fmtPct(share))}</span>
            {b.project_cwd && <ProjectTag cwd={b.project_cwd} />}
          </span>
        ),
      } : { icon: Crown, label: t.biggest, lead: true, extra: <span className="text-sm text-muted-foreground">{t.none}</span> },
    ]} />
  );
}
