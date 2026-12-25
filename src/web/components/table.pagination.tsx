import { useEffect } from "react";
import { words } from "../../lang/lang.ts";
import { Pagination } from "@/components/pagination.tsx";
import { fmtInt } from "@/lib/format.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { PAGE_SIZES } from "@/lib/table.query.ts";

const SAY = words(
  {
    total: (n: number, noun: string | undefined) => `${fmtInt(n)} ${n === 1 ? (noun ?? "rows").replace(/s$/, "") : noun ?? "rows"}`,
    showing: (from: number, to: number, total: number) => `Showing ${fmtInt(from)}–${fmtInt(to)} of ${fmtInt(total)}`,
    nav: (label: string) => `${label} pagination`, perPage: "Rows per page",
  },
  {
    total: (n, noun) => `${fmtInt(n)} ${noun ?? "baris"}`,
    showing: (from, to, total) => `Menampilkan ${fmtInt(from)}–${fmtInt(to)} dari ${fmtInt(total)}`,
    nav: (label) => `Halaman ${label}`, perPage: "Baris per halaman",
  },
);

/** "Showing x–y of z", page buttons and a rows-per-page select; a single page shows only "n <noun>", and the select only when it could change something. */
export function TablePagination(p: { page: number; pageSize: number; total: number; onPage(n: number): void; onPageSize(n: number): void; sizes?: readonly number[]; label: string; noun?: string }) {
  const last = Math.max(1, Math.ceil(p.total / p.pageSize));
  const page = Math.min(p.page, last);
  const phone = usePhone();
  useEffect(() => {
    if (p.total > 0 && p.page > last) p.onPage(last); // data shrank under the current page
  }, [p.total, p.page, last]);
  if (p.total <= 0) return null;
  const sizes = p.sizes ?? PAGE_SIZES;
  const t = SAY();
  if (last === 1) return <p className="pt-3 text-sm text-muted-foreground tabular-nums">{t.total(p.total, p.noun)}</p>;
  const from = (page - 1) * p.pageSize + 1;
  const to = Math.min(page * p.pageSize, p.total);
  return (
    <nav aria-label={t.nav(p.label)} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-3 text-sm text-muted-foreground">
      <span className="tabular-nums">{t.showing(from, to, p.total)}</span>
      <Pagination table places={phone ? 5 : 7} page={page} last={last} onPage={p.onPage} />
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
