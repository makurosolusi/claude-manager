import type { ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp, type LucideIcon } from "lucide-react";
import { Spark } from "@/components/project.spark.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtDeltaPct } from "@/lib/format.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    isNew: "New this period", noPrior: "No prior data", unchanged: "unchanged", up: "up", down: "down",
    from: (v: string) => `from ${v}`, prev: "prev", vsPrev: "vs prev", perDay: (label: string) => `${label} per day`,
  },
  {
    isNew: "Baru di periode ini", noPrior: "Belum ada data sebelumnya", unchanged: "tetap", up: "naik", down: "turun",
    from: (v) => `dari ${v}`, prev: "sebelumnya", vsPrev: "dibanding sebelumnya", perDay: (label) => `${label} per hari`,
  },
);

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

/** Deltas whose magnitude rounds below this read as "no change". */
const DELTA_EPSILON = 0.05;

function DeltaLine({ value, unit, periodLabel, prevLabel, trend, isNew }: KpiDelta) {
  const t = SAY();
  if (isNew) return <span className="text-xs text-muted-foreground">{t.isNew}</span>;
  if (value === null && !prevLabel) return <span className="text-xs text-fg-subtle">{t.noPrior}</span>;
  const flat = value !== null && Math.abs(value) < DELTA_EPSILON;
  const dir = value === null ? trend : flat ? undefined : value > 0 ? "up" : "down";
  const Icon = dir === "up" ? ArrowUp : dir === "down" ? ArrowDown : ArrowRight;
  const amount = value === null ? t.from(prevLabel!) : unit === "pct" ? (flat ? "0.0%" : fmtDeltaPct(value)) : `${flat ? "0.0" : Math.abs(value).toFixed(1)} pt`;
  return (
    <span className="flex flex-wrap items-center gap-x-1 text-xs">
      <span className="inline-flex items-center gap-0.5 font-medium text-muted-foreground tabular-nums">
        <Icon aria-hidden className="size-3" />
        <span className="sr-only">{t[dir ?? "unchanged"]} </span>
        {amount}
      </span>
      <span className="text-fg-subtle">{value === null ? t.prev : t.vsPrev} {periodLabel}</span>
    </span>
  );
}

/** One fact in a StatStrip. With `href` or `onClick` the whole tile can be pressed; without, it does not look pressable. */
export interface StatItem {
  label: string;
  value?: ReactNode;
  /** Change vs the previous period, under the value. */
  delta?: KpiDelta;
  /** Small muted line under the value ("2 working", "vs $8.20 last week"). */
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: ToneKey;
  /** Share used (0-100) as a thin bar; the number itself must be said in text. */
  meter?: number;
  /** Anything else under the value. Controls in it only work on a tile that cannot be pressed. */
  extra?: ReactNode;
  /** Spend per day (USD) for a sparkline beside the value; hidden on phones. */
  spark?: readonly number[];
  sparkLabel?: string;
  /** Makes the stat a link. */
  href?: string;
  /** Makes the stat a button. */
  onClick?: () => void;
  /** On/off state of a button that filters. */
  pressed?: boolean;
  disabled?: boolean;
  /** Tooltip saying what pressing does. */
  title?: string;
  /** The wider tile, first on a phone. */
  lead?: boolean;
}

/** Props of a stat strip. */
export interface StatStripProps {
  items: readonly StatItem[];
  /** Name of the strip for screen readers ("Spend this week"). */
  label: string;
  /** Said instead of the tiles when there is nothing to count. */
  empty?: string;
}

const CELL = "relative -mt-px -ml-px flex min-w-0 items-start gap-2 border-t border-l p-2.5 text-left sm:p-3";
const PRESSABLE = "cursor-pointer outline-hidden hover:bg-surface-hover/40 active:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 disabled:cursor-default disabled:hover:bg-transparent";

function Tile({ s }: { s: StatItem }) {
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">{s.icon && <s.icon aria-hidden className="size-3.5 shrink-0" />}<Truncate className="max-sm:whitespace-normal">{s.label}</Truncate></span>
        {s.value !== undefined && <span className={cn("truncate text-figure leading-7 font-semibold tracking-[-0.02em] tabular-nums", s.tone ? TONE_CLASSES[s.tone].text : "text-card-foreground")}>{typeof s.value === "string" ? <Truncate>{s.value}</Truncate> : s.value}</span>}
        {s.delta && <DeltaLine {...s.delta} />}
        {s.hint && (typeof s.hint === "string" ? <Truncate className="text-xs text-fg-subtle">{s.hint}</Truncate> : <span className="truncate text-xs text-fg-subtle">{s.hint}</span>)}
        {s.meter !== undefined && (
          <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-muted">
            <span className={cn("block h-full rounded-full", s.tone ? TONE_CLASSES[s.tone].dot : "bg-foreground/60")} style={{ width: `${s.meter}%` }} />
          </span>
        )}
        {s.extra}
      </span>
      {s.spark && <Spark values={s.spark} label={s.sparkLabel ?? SAY().perDay(s.label)} width={56} height={24} className="shrink-0 self-end max-sm:hidden" />}
    </>
  );
}

/**
 * The one fact tile: a compact row of stats (one bordered strip, cells split by rules).
 * Phones show 2 per row; a strip with period changes is one swipeable row instead, so the list under it stays on the first screen.
 */
export function StatStrip({ items, label, empty }: StatStripProps) {
  if (empty) return <section aria-label={label}><p className="rounded-lg border bg-card p-3 text-sm text-muted-foreground shadow-raised">{empty}</p></section>;
  const swipe = items.some((s) => s.delta);
  const wide = swipe || items.some((s) => s.extra);
  return (
    // `relative` (strip and tile) keeps the change's absolute sr-only text inside the swiping row; without it the whole page scrolls sideways.
    <section aria-label={label} className={cn("relative grid grid-cols-2 overflow-hidden rounded-lg border bg-card shadow-raised",
      wide ? "sm:max-lg:grid-cols-2 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none" : "sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none",
      swipe && "max-sm:flex max-sm:snap-x max-sm:overflow-x-auto")}>
      {items.map((s) => {
        const cell = cn(CELL, swipe && "max-sm:w-40 max-sm:shrink-0 max-sm:snap-start", s.lead && "max-sm:order-first max-sm:w-64", s.pressed && "bg-accent/60 shadow-[inset_0_-2px_0_var(--color-foreground)]");
        if (s.href) return <a key={s.label} href={s.href} title={s.title} className={cn(cell, PRESSABLE)}><Tile s={s} /></a>;
        if (s.onClick) return <button key={s.label} type="button" title={s.title} aria-pressed={s.pressed} disabled={s.disabled} onClick={s.onClick} className={cn(cell, PRESSABLE)}><Tile s={s} /></button>;
        return <div key={s.label} className={cell}><Tile s={s} /></div>;
      })}
    </section>
  );
}
