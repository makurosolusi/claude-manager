import { createContext, useContext, useRef, useState } from "react";
import { Pagination } from "@/components/pagination.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { range: (from: number, to: number, total: number) => `${fmtInt(from)}–${fmtInt(to)} of ${fmtInt(total)}`, pages: (label: string) => `Pages of ${label}`, finished: (n: number) => `${fmtInt(n)} done`, dropped: (n: number) => `${fmtInt(n)} dropped` },
  { range: (from, to, total) => `${fmtInt(from)}–${fmtInt(to)} dari ${fmtInt(total)}`, pages: (label) => `Halaman ${label}`, finished: (n) => `${fmtInt(n)} selesai`, dropped: (n) => `${fmtInt(n)} dihentikan` },
);

/** One page of `items`. The page is a place in the list: rows that come or go leave it where it is, and one that emptied falls back for good.
 * It opens on the page of item `start`; after that only he moves it. */
export function usePager<T>(items: readonly T[], size: number, start = 0) {
  const [page, setPage] = useState(() => Math.max(0, Math.floor(start / size)));
  const at = Math.min(page, Math.max(0, Math.ceil(items.length / size) - 1));
  if (at !== page) setPage(at);
  return { visible: items.slice(at * size, (at + 1) * size), pager: { page: at, size, total: items.length, onPage: setPage } };
}

/**
 * Turning the pages of a list that goes on (`more`): a page not full yet is read first, so no row is skipped. `read` reads until the list
 * holds `want` rows, none are left or one fails, and answers with its length; undefined while a read already runs.
 */
export function useReadingPager(pager: { page: number; size: number; total: number; onPage: (page: number) => void }, more: boolean, read: (want: number) => Promise<number> | undefined) {
  const turns = useRef(0); // his page turns: a read he turned away from no longer moves him
  return (to: number) => {
    const { page, size, total, onPage } = pager;
    const turn = () => { turns.current++; onPage(to); };
    if (to < page || !more || (to + 1) * size <= total) return turn();
    // Never past the page where the unseen rows begin.
    const at = Math.min(to, Math.floor(total / size));
    const mark = turns.current;
    const reading = read((at + 1) * size);
    if (!reading) {
      if (to * size < total) turn();
      return;
    }
    void reading.then((length) => { if (mark === turns.current && at * size < length) onPage(at); });
  };
}

/** Set by a card around what opens inside it: lists there page at this size. Elsewhere unset, and they show whole. */
export const CardPageSize = createContext<number | undefined>(undefined);

/** `usePager` at the card's page size; outside a card one page holds everything, so no pager shows. */
export function useCardPager<T>(items: readonly T[], start?: number) {
  return usePager(items, useContext(CardPageSize) ?? Math.max(1, items.length), start);
}

export interface PagerProps {
  /** From 0. */ page: number; size: number; total: number; onPage: (page: number) => void;
  /** What the list is, for a screen reader. */ label: string;
  /** Inside a menu: the buttons are entries its arrow keys reach. */ menu?: boolean;
  /** The list goes on beyond `total` (not read yet): "of 40+", and Next on the last page asks for one past it. */ more?: boolean;
  className?: string;
  /** How many of `total` are finished, said after the range: the title beside the list counts the unfinished ones only. */ finished?: number;
  /** How many of `total` were dropped, said after `finished`. */ dropped?: number;
}

/** "1–4 of 13" with the page numbers under a short list; nothing when one page holds it all. */
export function Pager({ page, size, total, onPage, label, menu, more, className, finished, dropped }: PagerProps) {
  if (total <= size && !more) return null;
  const t = SAY();
  return (
    <div role="group" aria-label={t.pages(label)} className={cn("flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground", className)}>
      <span role="status" className="tabular-nums">{t.range(page * size + 1, Math.min(total, (page + 1) * size), total)}{more && "+"}{!!finished && ` · ${t.finished(finished)}`}{!!dropped && ` · ${t.dropped(dropped)}`}</span>
      <Pagination page={page + 1} last={Math.max(1, Math.ceil(total / size))} onPage={(to) => onPage(to - 1)} menu={menu} more={more} />
    </div>
  );
}
