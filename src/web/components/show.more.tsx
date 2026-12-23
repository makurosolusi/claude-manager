import { useState } from "react";
import { words } from "../../lang/lang.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";

/** How many items a list shows before "Show more" (T-563 owner addition): widgets 5, panels 20. */
export const SHOW_MORE_WIDGET = 5;
export const SHOW_MORE_PANEL = 20;

export interface ShowMoreOptions { initial?: number; step?: number }

/** The visible slice of `items` when `shown` are revealed, and how many are left. */
export function showMoreSlice<T>(items: readonly T[], shown: number): { visible: T[]; left: number } {
  const n = Math.max(0, Math.min(shown, items.length));
  return { visible: items.slice(0, n), left: items.length - n };
}

/** Caps a list at `initial` items (default the panel cap); `more()` reveals the next `step` (default `initial`). */
export function useShowMore<T>(items: readonly T[], { initial = SHOW_MORE_PANEL, step = initial }: ShowMoreOptions = {}) {
  const [shown, setShown] = useState(initial);
  const { visible, left } = showMoreSlice(items, shown);
  return { visible, left, more: () => setShown((s) => s + step) };
}

export interface ShowMoreProps {
  /** Items still hidden; nothing renders when 0 and there is no `seeAll`. */
  left: number;
  onMore: () => void;
  /** Widgets: a "See all" link to the full page. */
  seeAll?: { href: string; label?: string };
  className?: string;
}

const LINK = "focus-ring inline-flex items-center rounded-md px-2 text-meta font-medium text-muted-foreground hover:bg-accent hover:text-foreground min-h-8 max-sm:min-h-touch motion-safe:transition-colors motion-safe:duration-(--motion-press)";

const SAY = words(
  { more: (left: number) => `Show more (${left} left)`, all: "See all" },
  { more: (left) => `Tampilkan lagi (sisa ${fmtInt(left)})`, all: "Lihat semua" },
);

/** "Show more (N left)" under a capped list, with an optional "See all" link. */
export function ShowMore({ left, onMore, seeAll, className }: ShowMoreProps) {
  if (left <= 0 && !seeAll) return null;
  return (
    <div className={cn("flex items-center justify-between gap-2", className)}>
      {left > 0 ? <button type="button" onClick={onMore} className={LINK}>{SAY().more(left)}</button> : <span />}
      {seeAll && <a href={seeAll.href} className={LINK}>{seeAll.label ?? SAY().all}</a>}
    </div>
  );
}
