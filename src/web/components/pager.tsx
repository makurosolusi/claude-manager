import { createContext, useContext, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { range: (from: number, to: number, total: number) => `${fmtInt(from)}–${fmtInt(to)} of ${fmtInt(total)}`, back: "Previous page", next: "Next page", pages: (label: string) => `Pages of ${label}` },
  { range: (from, to, total) => `${fmtInt(from)}–${fmtInt(to)} dari ${fmtInt(total)}`, back: "Halaman sebelumnya", next: "Halaman berikutnya", pages: (label) => `Halaman ${label}` },
);

/** One page of `items`. The page is a place in the list: rows that come or go leave it where it is, and one that emptied falls back for good. */
export function usePager<T>(items: readonly T[], size: number) {
  const [page, setPage] = useState(0);
  const at = Math.min(page, Math.max(0, Math.ceil(items.length / size) - 1));
  if (at !== page) setPage(at);
  return { visible: items.slice(at * size, (at + 1) * size), pager: { page: at, size, total: items.length, onPage: setPage } };
}

/**
 * Turning the pages of a list that goes on (`more`): a page not full yet is read first, so no row is skipped. `read` reads until the list
 * holds `want` rows, none are left or one fails, and answers with its length; undefined while a read already runs.
 */
export function useReadingPager(pager: { page: number; size: number; total: number; onPage: (page: number) => void }, more: boolean, read: (want: number) => Promise<number> | undefined) {
  const backs = useRef(0); // Previous presses: a read he turned back from no longer moves him
  return (to: number) => {
    const { page, size, total, onPage } = pager;
    if (to < page) backs.current++;
    if (to < page || !more || (to + 1) * size <= total) return onPage(to);
    // Never past the page where the unseen rows begin.
    const at = Math.min(to, Math.floor(total / size));
    const mark = backs.current;
    const reading = read((at + 1) * size);
    if (!reading) {
      if (to * size < total) onPage(to);
      return;
    }
    void reading.then((length) => { if (mark === backs.current && at * size < length) onPage(at); });
  };
}

/** Set by a card around what opens inside it: lists there page at this size. Elsewhere unset, and they show whole. */
export const CardPageSize = createContext<number | undefined>(undefined);

/** `usePager` at the card's page size; outside a card one page holds everything, so no pager shows. */
export function useCardPager<T>(items: readonly T[]) {
  return usePager(items, useContext(CardPageSize) ?? Math.max(1, items.length));
}

export interface PagerProps {
  /** From 0. */ page: number; size: number; total: number; onPage: (page: number) => void;
  /** What the list is, for a screen reader. */ label: string;
  /** Inside a menu: the buttons are entries its arrow keys reach. */ menu?: boolean;
  /** The list goes on beyond `total` (not read yet): "of 40+", and Next on the last page asks for one past it. */ more?: boolean;
  className?: string;
}

/** "1–4 of 13" with previous and next under a short list; nothing when one page holds it all. A button at its end stays focusable. */
export function Pager({ page, size, total, onPage, label, menu, more, className }: PagerProps) {
  if (total <= size && !more) return null;
  const t = SAY();
  const last = Math.ceil(total / size) - 1 + (more ? 1 : 0);
  const step = (to: number, name: string, Icon: typeof ChevronLeft) => {
    const off = to < 0 || to > last;
    return (
      <Button type="button" role={menu ? "menuitem" : undefined} size="icon-xs" variant="ghost" aria-disabled={off || undefined} title={name} onClick={() => { if (!off) onPage(to); }} className="max-sm:size-11 aria-disabled:opacity-40">
        <Icon aria-hidden /><span className="sr-only">{name}</span>
      </Button>
    );
  };
  return (
    <div role="group" aria-label={t.pages(label)} className={cn("flex items-center justify-between gap-2 text-xs text-muted-foreground", className)}>
      <span role="status" className="tabular-nums">{t.range(page * size + 1, Math.min(total, (page + 1) * size), total)}{more && "+"}</span>
      <span className="flex gap-1">{step(page - 1, t.back, ChevronLeft)}{step(page + 1, t.next, ChevronRight)}</span>
    </div>
  );
}
