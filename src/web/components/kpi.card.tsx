import type { ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp, type LucideIcon } from "lucide-react";
import { Spark } from "@/components/project.spark.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtDeltaPct } from "@/lib/format.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";

/** Change vs the previous period; `value` null = no baseline. Shown in neutral grey (color is reserved for warnings). */
export interface KpiDelta {
  value: number | null;
  unit: "pct" | "pt";
  periodLabel: string;
  /** Previous-period value as text, shown instead of a % when the % would be noise ("$8.23"). */
  prevLabel?: string;
  /** Direction of the change when only `prevLabel` is shown. */
  trend?: "up" | "down";
  /** Previous period had nothing: "New this period". */
  isNew?: boolean;
}

/** Props of a headline KPI panel. */
export interface KpiCardProps {
  label: string;
  value: ReactNode;
  delta?: KpiDelta;
  hint?: ReactNode;
  icon?: LucideIcon;
  /** Colours the value with the tone text token (e.g. cache hit level). */
  tone?: ToneKey;
}

/** Deltas whose magnitude rounds below this read as "no change". */
const DELTA_EPSILON = 0.05;

function DeltaLine({ value, unit, periodLabel, prevLabel, trend, isNew }: KpiDelta) {
  if (isNew) return <p className="text-xs text-muted-foreground">New this period</p>;
  if (value === null && !prevLabel) return <p className="text-xs text-fg-subtle">No prior data</p>;
  const flat = value !== null && Math.abs(value) < DELTA_EPSILON;
  const dir = value === null ? trend : flat ? undefined : value > 0 ? "up" : "down";
  const Icon = dir === "up" ? ArrowUp : dir === "down" ? ArrowDown : ArrowRight;
  const word = dir ?? "unchanged";
  const amount = value === null ? `from ${prevLabel}` : unit === "pct" ? (flat ? "0.0%" : fmtDeltaPct(value)) : `${flat ? "0.0" : Math.abs(value).toFixed(1)} pt`;
  return (
    <p className="flex items-center gap-1 text-xs whitespace-nowrap">
      <span className="inline-flex items-center gap-0.5 font-medium text-muted-foreground tabular-nums">
        <Icon aria-hidden className="size-3" />
        <span className="sr-only">{word} </span>
        {amount}
      </span>
      <span className="text-fg-subtle">{value === null ? "prev" : "vs prev"} {periodLabel}</span>
    </p>
  );
}

/** Headline metric panel: label, large tabular value, optional neutral delta and hint line. */
export function KpiCard({ label, value, delta, hint, icon: Icon, tone }: KpiCardProps) {
  return (
    // `relative` keeps the delta's absolute sr-only text inside a scrolling row; without it the whole page scrolls sideways.
    <section className="relative flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4">
      <h2 className="flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">
        {Icon && <Icon aria-hidden className="size-4 shrink-0" />}
        {label}
      </h2>
      <div className={cn("truncate text-[28px] leading-none font-semibold tracking-[-0.02em] tabular-nums", tone ? TONE_CLASSES[tone].text : "text-card-foreground")}>{value}</div>
      {(delta || hint) && (
        <div className="flex flex-col gap-0.5">
          {delta && <DeltaLine {...delta} />}
          {hint && <p className="text-xs text-fg-subtle">{hint}</p>}
        </div>
      )}
    </section>
  );
}

/** One number in a StatStrip. */
export interface StatItem {
  label: string;
  value: ReactNode;
  /** Small muted line under the value ("2 working", "vs $8.20 last week"). */
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: ToneKey;
  /** Spend per day (USD) for a sparkline beside the value; hidden on screens narrower than 390 px. */
  spark?: readonly number[];
  /** Makes the stat a link. */
  href?: string;
}

/** Props of a stat strip. */
export interface StatStripProps {
  items: readonly StatItem[];
  /** Name of the strip for screen readers ("Spend this week"). */
  label: string;
}

/** A compact row of stats (one bordered strip, cells split by rules); 2 per row on phones, all in one row from `sm`. */
export function StatStrip({ items, label }: StatStripProps) {
  return (
    <section aria-label={label} className="grid grid-cols-2 overflow-hidden rounded-lg border bg-card sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none">
      {items.map((s) => {
        const body = (
          <>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">{s.icon && <s.icon aria-hidden className="size-3.5 shrink-0" />}<Truncate>{s.label}</Truncate></span>
              <span className={cn("truncate text-xl leading-none font-semibold tracking-[-0.02em] tabular-nums", s.tone ? TONE_CLASSES[s.tone].text : "text-card-foreground")}>{typeof s.value === "string" ? <Truncate>{s.value}</Truncate> : s.value}</span>
              {s.hint && (typeof s.hint === "string" ? <Truncate className="text-xs text-fg-subtle">{s.hint}</Truncate> : <span className="truncate text-xs text-fg-subtle">{s.hint}</span>)}
            </span>
            {s.spark && <Spark values={s.spark} label={`${s.label} per day`} width={56} height={24} className="shrink-0 max-[389px]:hidden" />}
          </>
        );
        const cell = "-mt-px -ml-px flex min-w-0 items-end gap-2 border-t border-l p-3";
        return s.href
          ? <a key={s.label} href={s.href} className={cn(cell, "outline-hidden hover:bg-surface-hover/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring")}>{body}</a>
          : <div key={s.label} className={cell}>{body}</div>;
      })}
    </section>
  );
}
