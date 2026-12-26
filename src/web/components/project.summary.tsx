import { ArrowDown, ArrowRight, ArrowUp, Crown, DollarSign, Gauge, Radio } from "lucide-react";
import { StatStrip } from "@/components/kpi.card.tsx";
import { cacheExplainer } from "@/components/project.card.tsx";
import { words } from "../../lang/lang.ts";
import { fmtDeltaPct, fmtInt, fmtPct, fmtUsd, fmtUsdExact, plural } from "@/lib/format.ts";
import { projectName, type ProjectsSummary } from "@/lib/projects.view.ts";
import { cacheLevel } from "@/lib/status.level.ts";

const SAY = words(
  {
    loadingChange: "Loading the change", isNew: "New this period", noEarlier: "No earlier period to compare", from: (v: string) => `from ${v}`,
    previous: (period: string, v: string) => `Previous ${period}: ${v}`, unchanged: "unchanged", up: "up", down: "down",
    versus: (amount: string, period: string) => `${amount} vs prev. ${period}`,
    summary: "Summary", activeNow: "Active now", withLive: "with a live session", nothingRunning: "nothing running", showAll: "Show every project", showLive: "Show only live projects",
    spend: "Spend (est.)", spendTip: "Spend of the listed projects. Click to sort by cost.", sparkLabel: "Spend over the period, listed projects",
    top: "Top project", noSpend: "no spend yet", open: (name: string) => `Open ${name}`, noProjectSpend: "No project has spend yet",
    cache: "Cache hit", poor: (n: number) => `${plural(n, "project")} poor · show`, healthy: "all healthy",
    nothing: "No spend and no live chats in these projects for this period.",
    plusHidden: (usd: string, n: number) => `plus ${usd} in ${plural(n, "hidden folder")}`, showHidden: "Show the temporary and removed folders",
  },
  {
    loadingChange: "Memuat perubahan", isNew: "Baru di periode ini", noEarlier: "Belum ada periode sebelumnya", from: (v) => `dari ${v}`,
    previous: (period, v) => `${period} sebelumnya: ${v}`, unchanged: "tetap", up: "naik", down: "turun",
    versus: (amount, period) => `${amount} dibanding ${period} sebelumnya`,
    summary: "Ringkasan", activeNow: "Aktif sekarang", withLive: "ada session aktif", nothingRunning: "tidak ada yang berjalan", showAll: "Tampilkan semua proyek", showLive: "Tampilkan proyek aktif saja",
    spend: "Biaya (perk.)", spendTip: "Biaya proyek yang terdaftar. Klik untuk mengurutkan menurut biaya.", sparkLabel: "Biaya selama periode ini, proyek yang terdaftar",
    top: "Proyek teratas", noSpend: "belum ada biaya", open: (name) => `Buka ${name}`, noProjectSpend: "Belum ada proyek yang memakai biaya",
    cache: "Cache hit", poor: (n) => `${fmtInt(n)} proyek buruk · tampilkan`, healthy: "semuanya sehat",
    nothing: "Belum ada biaya atau chat aktif di proyek ini pada periode ini.",
    plusHidden: (usd, n) => `ditambah ${usd} di ${fmtInt(n)} folder tersembunyi`, showHidden: "Tampilkan folder sementara dan yang sudah dihapus",
  },
);
/** Deltas whose magnitude rounds below this read as "no change" (same rule as the KPI cards). */
const DELTA_EPSILON = 0.05;
/** At or above this % change the delta shows the previous amount instead. */
const HUGE_DELTA_PCT = 1000;

function Delta({ s, period }: { s: ProjectsSummary; period: string }) {
  const t = SAY();
  if (s.delta === undefined || s.prev === undefined) return <span className="inline-block h-3 w-28 animate-pulse rounded-sm bg-muted" aria-label={t.loadingChange} />;
  if (s.isNew) return <>{t.isNew}</>;
  if (s.delta === null || s.prev === null) return <>{t.noEarlier}</>;
  const flat = Math.abs(s.delta) < DELTA_EPSILON;
  const Icon = flat ? ArrowRight : s.delta > 0 ? ArrowUp : ArrowDown;
  // A huge % is noise (a tiny previous period): say what it was instead.
  const amount = flat ? "0.0%" : Math.abs(s.delta) >= HUGE_DELTA_PCT ? t.from(fmtUsd(s.prev)) : fmtDeltaPct(s.delta);
  return (
    // Inline, not flex: a flex row would move the whole sentence below a lone arrow when it does not fit beside it.
    <span className="whitespace-normal tabular-nums" title={t.previous(period, fmtUsdExact(s.prev))}>
      <Icon aria-hidden className="mr-0.5 inline size-3 align-[-2px]" /><span className="sr-only">{flat ? t.unchanged : s.delta > 0 ? t.up : t.down} </span>
      {t.versus(amount, period)}
    </span>
  );
}

interface Props {
  summary: ProjectsSummary | undefined;
  /** "30 days" etc., for the delta line. */
  period: string;
  poorCache: number;
  liveOn: boolean;
  costOn: boolean;
  poorOn: boolean;
  onLive: () => void;
  onCost: () => void;
  onTop: (project: string) => void;
  onPoor: () => void;
  /** Spend in the temporary or removed folders left out of the list; absent while they are listed. */
  aside?: { count: number; cost: number } | undefined;
  onShowAside?: () => void;
}

/** Header strip over the listed projects (the cards below add up to it): live, spend with sparkline and delta, top project and cache health; each stat filters, sorts or opens. */
export function ProjectsSummaryStrip({ summary: s, period, poorCache, liveOn, costOn, poorOn, onLive, onCost, onTop, onPoor, aside, onShowAside }: Props) {
  const t = SAY();
  if (!s) {
    return <div aria-hidden className="h-40 animate-pulse rounded-lg border bg-muted/40 sm:h-[76px]" />;
  }
  const hiddenSpend = aside?.cost ? aside : undefined;
  const tone = cacheLevel(s.cache);
  // A pressed filter keeps its tiles, so it can be switched off again.
  const nothing = !hiddenSpend && !s.live && !s.cost &&s.prev !== undefined && !s.prev && !poorCache && !liveOn && !costOn && !poorOn;
  return (
    <StatStrip label={t.summary} empty={nothing ? t.nothing : undefined} items={[
      { label: t.activeNow, icon: Radio, value: fmtInt(s.live), hint: s.live ? t.withLive : t.nothingRunning, tone: s.live ? "success" : undefined, pressed: liveOn, onClick: onLive, title: liveOn ? t.showAll : t.showLive },
      { label: t.spend, icon: DollarSign, value: fmtUsd(s.cost), spark: s.spark, sparkLabel: t.sparkLabel,
        ...(hiddenSpend
          ? { hint: <><span className="block whitespace-normal">{t.plusHidden(fmtUsd(hiddenSpend.cost), hiddenSpend.count)}</span><Delta s={s} period={period} /></>, onClick: onShowAside, title: t.showHidden }
          : { hint: <Delta s={s} period={period} />, pressed: costOn, onClick: onCost, title: t.spendTip }) },
      { label: t.top, icon: Crown, value: s.top ? projectName(s.top) : "—", hint: s.top ? `${fmtUsd(s.top.cost_usd)} · ${fmtPct(s.topShare)}` : t.noSpend,
        onClick: () => s.top && onTop(s.top.project), title: s.top ? t.open(projectName(s.top)) : t.noProjectSpend },
      { label: t.cache, icon: Gauge, value: fmtPct(s.cache), tone: tone === "success" ? undefined : tone, hint: poorCache ? t.poor(poorCache) : t.healthy, pressed: poorOn, onClick: onPoor, title: cacheExplainer() },
    ]} />
  );
}
