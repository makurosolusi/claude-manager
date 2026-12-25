// The one pagination: previous, page numbers, next. `Pager` (cards) and `TablePagination` (tables) both draw it.
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { first: "First page", previous: "Previous page", next: "Next page", last: "Last page", page: (n: number) => `Page ${n}`, jump: (n: number) => `Jump to page ${n}` },
  { first: "Halaman pertama", previous: "Halaman sebelumnya", next: "Halaman berikutnya", last: "Halaman terakhir", page: (n) => `Halaman ${n}`, jump: (n) => `Lompat ke halaman ${n}` },
);

/** How far "…" moves. */
const JUMP = 5;

/** A page number, a "…" that opens page `jump`, or the inert "…" for pages not read yet. Pages count from 1. */
export type PagePlace = number | { jump: number } | "more";

const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** The places between previous and next: every page when they fit in `places` (5 or 7), else always exactly `places`, so buttons stay put. */
export function pageWindow(page: number, last: number, places = 5, more = false): PagePlace[] {
  /** The "…" for the hidden pages `from`–`to`: it moves JUMP pages and stays inside them. */
  const gap = (from: number, to: number): PagePlace => ({ jump: Math.min(to, Math.max(from, from > page ? page + JUMP : page - JUMP)) });
  if (more) {
    // The end is unknown, so the last place says only that there is more.
    if (last < places) return [...run(1, last), "more"];
    if (page <= places - 2) return [...run(1, places - 1), "more"];
    const size = places - 3;
    const from = Math.min(page - Math.floor((size - 1) / 2), last - size + 1);
    return [1, gap(2, from - 1), ...run(from, from + size - 1), "more"];
  }
  if (last <= places) return run(1, last);
  const side = (places - 5) / 2;
  const edge = places - 2;
  if (page <= edge - side) return [...run(1, edge), gap(edge + 1, last - 1), last];
  if (page > last - (edge - side)) return [1, gap(2, last - edge), ...run(last - edge + 1, last)];
  return [1, gap(2, page - side - 1), ...run(page - side, page + side), gap(page + side + 1, last - 1), last];
}

// Cards: 24 px to the eye, 44 px to a finger (TAP).
const CARD = cn(TAP, "min-w-6 px-1 tabular-nums");
// Tables: 32 px, on a phone 44 px high and as wide as the row allows.
const TABLE = "tabular-nums max-sm:h-11 max-sm:w-11 max-sm:min-w-0 max-sm:shrink";

export interface PaginationProps {
  /** From 1. */ page: number; last: number; onPage: (page: number) => void;
  /** Cards are small and quiet; tables are larger and have first and last buttons where there is room. */
  table?: boolean;
  /** How many places stand between previous and next: 5, or 7 where there is room. */
  places?: 5 | 7;
  /** Inside a menu: the buttons are entries its arrow keys reach. */ menu?: boolean;
  /** The list goes on beyond `last`: Next there asks for one page past it. */ more?: boolean;
}

export function Pagination({ page, last, onPage, table, places = 5, menu, more }: PaginationProps) {
  const t = SAY();
  const role = menu ? "menuitem" : undefined;
  const arrow = (to: number, off: boolean, name: string, Icon: typeof ChevronLeft, extra?: string) => (
    <Button type="button" role={role} size={table ? "icon-sm" : "icon-xs"} variant={table ? "outline" : "ghost"} aria-disabled={off || undefined} title={name} onClick={() => { if (!off) onPage(to); }} className={cn(table ? TABLE : TAP, "aria-disabled:opacity-40", extra)}>
      <Icon aria-hidden /><span className="sr-only">{name}</span>
    </Button>
  );
  const button = (to: number, name: string, text: string | number, current = false) => (
    <Button key={name} type="button" role={role} size={table ? "icon-sm" : "xs"} variant={current ? "default" : "ghost"} aria-label={name} aria-current={current ? "page" : undefined} onClick={() => { if (!current) onPage(to); }} className={table ? TABLE : CARD}>
      {text}
    </Button>
  );
  return (
    <div className={table ? "flex items-center gap-1 max-sm:w-full max-sm:justify-center" : cn("ml-auto flex items-center gap-0.5 max-sm:max-w-80 max-sm:grow max-sm:justify-between max-sm:gap-2 pointer-coarse:max-w-80 pointer-coarse:grow pointer-coarse:justify-between pointer-coarse:gap-2", TAP_SPACE)}>
      {table && arrow(1, page <= 1, t.first, ChevronsLeft, "max-sm:hidden")}
      {arrow(page - 1, page <= 1, t.previous, ChevronLeft)}
      {pageWindow(page, last, places, more).map((place) => {
        if (place === "more") return <span key="more" aria-hidden className="px-1">…</span>;
        if (typeof place === "number") return button(place, t.page(place), place, place === page);
        return button(place.jump, t.jump(place.jump), "…");
      })}
      {arrow(page + 1, page >= last + (more ? 1 : 0), t.next, ChevronRight)}
      {table && arrow(last, page >= last, t.last, ChevronsRight, "max-sm:hidden")}
    </div>
  );
}
