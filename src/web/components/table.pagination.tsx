import { useEffect } from "react";
import { words } from "../../lang/lang.ts";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { PAGE_SIZES } from "@/lib/table.query.ts";

/** Page numbers to show: first, last, current±1, with `"gap"` where numbers are skipped. */
export function pageWindow(page: number, last: number): (number | "gap")[] {
  const keep = [...new Set([1, page - 1, page, page + 1, last])].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
  return keep.flatMap((n, i) => (i > 0 && n - keep[i - 1]! > 1 ? ["gap" as const, n] : [n]));
}

const SAY = words(
  {
    total: (n: number, noun: string | undefined) => `${fmtInt(n)} ${n === 1 ? (noun ?? "rows").replace(/s$/, "") : noun ?? "rows"}`,
    showing: (from: number, to: number, total: number) => `Showing ${fmtInt(from)}–${fmtInt(to)} of ${fmtInt(total)}`,
    nav: (label: string) => `${label} pagination`, first: "First page", previous: "Previous page", next: "Next page", last: "Last page",
    pageOf: (page: number, last: number) => `Page ${page} of ${last}`, page: (n: number) => `Page ${n}`, perPage: "Rows per page",
  },
  {
    total: (n, noun) => `${fmtInt(n)} ${noun ?? "baris"}`,
    showing: (from, to, total) => `Menampilkan ${fmtInt(from)}–${fmtInt(to)} dari ${fmtInt(total)}`,
    nav: (label) => `Halaman ${label}`, first: "Halaman pertama", previous: "Halaman sebelumnya", next: "Halaman berikutnya", last: "Halaman terakhir",
    pageOf: (page, last) => `Halaman ${page} dari ${last}`, page: (n) => `Halaman ${n}`, perPage: "Baris per halaman",
  },
);

// 44px tap target below sm, 32px from sm up.
const BTN = "max-sm:size-11";

/** "Showing x–y of z", page buttons and a rows-per-page select; a single page shows only "n <noun>", and the select only when it could change something. */
export function TablePagination(p: { page: number; pageSize: number; total: number; onPage(n: number): void; onPageSize(n: number): void; sizes?: readonly number[]; label: string; noun?: string }) {
  const last = Math.max(1, Math.ceil(p.total / p.pageSize));
  const page = Math.min(p.page, last);
  useEffect(() => {
    if (p.total > 0 && p.page > last) p.onPage(last); // data shrank under the current page
  }, [p.total, p.page, last]);
  if (p.total <= 0) return null;
  const sizes = p.sizes ?? PAGE_SIZES;
  const t = SAY();
  if (last === 1) return <p className="pt-3 text-sm text-muted-foreground tabular-nums">{t.total(p.total, p.noun)}</p>;
  const from = (page - 1) * p.pageSize + 1;
  const to = Math.min(page * p.pageSize, p.total);
  const go = (n: number, label: string, Icon: typeof ChevronLeft, off: boolean) => (
    <Button variant="outline" size="icon-sm" className={BTN} aria-label={label} disabled={off} onClick={() => p.onPage(n)}>
      <Icon aria-hidden />
    </Button>
  );
  return (
    <nav aria-label={t.nav(p.label)} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-3 text-sm text-muted-foreground">
      <span className="tabular-nums">{t.showing(from, to, p.total)}</span>
      <div className="flex items-center gap-1">
        {go(1, t.first, ChevronsLeft, page <= 1)}
        {go(page - 1, t.previous, ChevronLeft, page <= 1)}
        <span className="px-2 tabular-nums sm:hidden">{t.pageOf(page, last)}</span>
        <ol className="flex items-center gap-1 max-sm:hidden">
          {pageWindow(page, last).map((n, i) => (
            <li key={n === "gap" ? `gap${i}` : n}>
              {n === "gap" ? (
                <Ellipsis aria-hidden className="mx-1 size-4" />
              ) : (
                <Button
                  variant={n === page ? "default" : "ghost"}
                  size="icon-sm"
                  aria-label={t.page(n)}
                  aria-current={n === page ? "page" : undefined}
                  className={cn("tabular-nums", n === page && "pointer-events-none")}
                  onClick={() => p.onPage(n)}
                >
                  {n}
                </Button>
              )}
            </li>
          ))}
        </ol>
        {go(page + 1, t.next, ChevronRight, page >= last)}
        {go(last, t.last, ChevronsRight, page >= last)}
      </div>
      {sizes.length > 1 && p.total > Math.min(...sizes) ? (
      <label className="flex items-center gap-2">
        {t.perPage}
        <select
          value={p.pageSize}
          onChange={(e) => p.onPageSize(Number(e.target.value))}
          className="h-8 max-sm:h-11 rounded-md border bg-background px-2 text-foreground outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      ) : <span />}
    </nav>
  );
}
