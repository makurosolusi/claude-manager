import { cn } from "@/lib/cn.ts";
import { fmtTime } from "@/lib/format.ts";
import { useNow } from "@/lib/now.ts";
import { stampOf } from "@/lib/stamp.ts";

/** When something came out, "11:22 · 5m ago", the full date and time on hover; nothing when unknown. `clockOnly` leaves the day and age out. Ticks by itself, so a kept row stays right. */
export function Stamp({ at, clockOnly, className }: { at: string | null | undefined; clockOnly?: boolean; className?: string }) {
  const stamp = stampOf(at, useNow());
  if (!stamp) return null;
  return (
    <time dateTime={at!} title={fmtTime(at)} className={cn("text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums select-none", className)}>
      {clockOnly ? stamp.clock : stamp.age ? `${stamp.when} · ${stamp.age}` : stamp.when}
    </time>
  );
}
