import type { ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp, Crown, DollarSign, Gauge, Radio, type LucideIcon } from "lucide-react";
import { cacheExplainer } from "@/components/project.card.tsx";
import { words } from "../../lang/lang.ts";
import { Spark } from "@/components/project.spark.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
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
  },
  {
    loadingChange: "Memuat perubahan", isNew: "Baru di periode ini", noEarlier: "Belum ada periode sebelumnya", from: (v) => `dari ${v}`,
    previous: (period, v) => `${period} sebelumnya: ${v}`, unchanged: "tetap", up: "naik", down: "turun",
    versus: (amount, period) => `${amount} dibanding ${period} sebelumnya`,
    summary: "Ringkasan", activeNow: "Aktif sekarang", withLive: "ada session aktif", nothingRunning: "tidak ada yang berjalan", showAll: "Tampilkan semua proyek", showLive: "Tampilkan proyek aktif saja",
    spend: "Biaya (perk.)", spendTip: "Biaya proyek yang terdaftar. Klik untuk mengurutkan menurut biaya.", sparkLabel: "Biaya selama periode ini, proyek yang terdaftar",
    top: "Proyek teratas", noSpend: "belum ada biaya", open: (name) => `Buka ${name}`, noProjectSpend: "Belum ada proyek yang memakai biaya",
    cache: "Cache hit", poor: (n) => `${fmtInt(n)} proyek buruk · tampilkan`, healthy: "semuanya sehat",
  },
);
/** Deltas whose magnitude rounds below this read as "no change" (same rule as the KPI cards). */
const DELTA_EPSILON = 0.05;
/** At or above this % change the delta shows the previous amount instead. */
const HUGE_DELTA_PCT = 1000;

interface StatProps { icon: LucideIcon; label: string; value: ReactNode; sub?: ReactNode; pressed?: boolean; onClick: () => void; title: string; tone?: string; aside?: ReactNode }

function Stat({ icon: Icon, label, value, sub, pressed, onClick, title, tone, aside }: StatProps) {
  return (
    <button type="button" onClick={onClick} aria-pressed={pressed} title={title}
      className={cn("flex min-w-0 items-end gap-3 rounded-lg border bg-card p-3.5 text-left transition-colors outline-hidden hover:border-ring/60 hover:bg-surface-hover/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11", pressed && "border-ring bg-accent/60")}>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon aria-hidden className="size-3.5 shrink-0" />{label}</span>
        <span className={cn("truncate text-2xl leading-none font-semibold tracking-[-0.02em] tabular-nums", tone)}>{value}</span>
        {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
      </span>
      {aside}
    </button>
  );
}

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
    <span className="inline-flex items-center gap-0.5 tabular-nums" title={t.previous(period, fmtUsdExact(s.prev))}>
      <Icon aria-hidden className="size-3" /><span className="sr-only">{flat ? t.unchanged : s.delta > 0 ? t.up : t.down} </span>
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
}

/** Header strip over the listed projects (the cards below add up to it): live, spend with sparkline and delta, top project and cache health; each stat filters, sorts or opens. */
export function ProjectsSummaryStrip({ summary: s, period, poorCache, liveOn, costOn, poorOn, onLive, onCost, onTop, onPoor }: Props) {
  const t = SAY();
  if (!s) {
    return (
      <div aria-hidden className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <div key={i} className="h-[92px] animate-pulse rounded-lg border bg-muted/40" />)}
      </div>
    );
  }
  return (
    <section aria-label={t.summary} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat icon={Radio} label={t.activeNow} value={fmtInt(s.live)} sub={s.live ? t.withLive : t.nothingRunning}
        tone={s.live ? TONE_CLASSES.success.text : undefined} pressed={liveOn} onClick={onLive} title={liveOn ? t.showAll : t.showLive} />
      <Stat icon={DollarSign} label={t.spend} value={fmtUsd(s.cost)} sub={<Delta s={s} period={period} />} pressed={costOn} onClick={onCost} title={t.spendTip}
        aside={s.spark ? <Spark values={s.spark} label={t.sparkLabel}width={72} height={32} className="shrink-0 max-sm:hidden" /> : <span aria-hidden className="h-8 w-[72px] shrink-0 animate-pulse rounded-sm bg-muted max-sm:hidden" />} />
      <Stat icon={Crown} label={t.top} value={<span className="text-lg">{s.top ? projectName(s.top) : "—"}</span>} sub={s.top ? `${fmtUsd(s.top.cost_usd)} · ${fmtPct(s.topShare)}` : t.noSpend}
        onClick={() => s.top && onTop(s.top.project)} title={s.top ? t.open(projectName(s.top)) : t.noProjectSpend} />
      <Stat icon={Gauge} label={t.cache} value={fmtPct(s.cache)} tone={TONE_CLASSES[cacheLevel(s.cache)].text}
        sub={poorCache ? t.poor(poorCache) : t.healthy} pressed={poorOn} onClick={onPoor} title={cacheExplainer()} />
    </section>
  );
}
