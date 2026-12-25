import { cn } from "@/lib/cn.ts";
import { fmtUsd } from "@/lib/format.ts";
import { sparkPoints } from "@/lib/market.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { none: (label: string) => `${label}: no spend`, totals: (label: string, total: string, peak: string) => `${label}: ${total} in total, peak ${peak}` },
  { none: (label) => `${label}: belum ada biaya`, totals: (label, total, peak) => `${label}: total ${total}, puncak ${peak}` },
);

/** Spend over the period as a small line with a soft fill; the label carries the numbers for screen readers. */
export function Spark({ values, label, width = 120, height = 28, className }: { values: readonly number[]; label: string; width?: number; height?: number; className?: string }) {
  const pts = sparkPoints(values, width, height);
  const total = values.reduce((a, v) => a + v, 0);
  if (!pts || total === 0) {
    return <span role="img" aria-label={SAY().none(label)} className={cn("block border-b border-dashed", className)} style={{ width, height: height / 2 }} />;
  }
  const peak = Math.max(...values);
  return (
    <svg role="img" aria-label={SAY().totals(label, fmtUsd(total), fmtUsd(peak))} viewBox={`0 0 ${width} ${height}`} width={width} height={height} preserveAspectRatio="none" className={cn("overflow-visible text-chart-1", className)}>
      <polygon points={`0,${height} ${pts} ${width},${height}`} fill="currentColor" opacity={0.12} />
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
