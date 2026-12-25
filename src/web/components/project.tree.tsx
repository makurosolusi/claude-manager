import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown, TriangleAlert } from "lucide-react";
import { nextSort, type Column, type Sort } from "@/components/data.table.tsx";
import { colClass, splitError } from "@/components/data.table.body.tsx";
import { MOBILE_COL_W, TreeRow, type TreeRowCtx } from "@/components/project.tree.row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { treeKey } from "@/lib/projects.table.ts";
import { words } from "../../lang/lang.ts";
import type { FlatRow } from "@/lib/projects.tree.ts";

const HEAD = "z-10 h-9 border-b bg-[var(--table-bg,var(--background))] px-3 text-xs font-medium whitespace-nowrap text-muted-foreground max-sm:px-1.5 sm:sticky sm:top-12";
const SKELETON_ROWS = 8;
const SAY = words(
  { retry: "Try again", details: "Details", projects: "Projects", project: "Project", actions: "Actions" },
  { retry: "Coba lagi", details: "Rincian", projects: "Proyek", project: "Proyek", actions: "Tindakan" },
);

function Head({ c, sort, onSort }: { c: Column<FlatRow>; sort: Sort; onSort: (s: Sort) => void }) {
  const active = sort.key === c.sortKey;
  const Icon = active ? (sort.dir === "asc" ? ArrowUp : ArrowDown) : ChevronsUpDown;
  return (
    <th scope="col" aria-sort={c.sortKey ? (active ? (sort.dir === "asc" ? "ascending" : "descending") : "none") : undefined} className={cn(HEAD, colClass(c), MOBILE_COL_W[c.id], "max-sm:whitespace-normal max-sm:leading-tight", c.align !== "right" && "text-left")}>
      {!c.sortKey ? c.header : (
        <button type="button" onClick={() => onSort(nextSort(sort, c.sortKey!))} className={cn("group/sort inline-flex items-center gap-1 rounded-sm max-sm:min-h-11 outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring", active && "text-foreground", c.align === "right" && "flex-row-reverse")}>
          {c.header}
          <Icon aria-hidden className={cn("size-3", !active && "opacity-0 group-hover/sort:opacity-60")} />
        </button>
      )}
    </th>
  );
}

interface Props {
  rows: FlatRow[] | undefined;
  ctx: TreeRowCtx;
  /** Header checkbox (select every visible project); absent in read-only mode. */
  selectAll?: ReactNode;
  sort: Sort;
  onSort: (s: Sort) => void;
  stale?: boolean;
  error?: Error;
  onRetry: () => void;
  empty: ReactNode;
}

/** The Projects tree as an ARIA treegrid: roving focus on rows, ↑/↓/←/→/Home/End, Space selects, Enter opens. */
export function ProjectTree({ rows, ctx, selectAll, sort, onSort, stale, error, onRetry, empty }: Props) {
  const ref = useRef<HTMLTableElement>(null);
  const [focus, setFocus] = useState(0);
  const at = rows ? Math.min(focus, Math.max(0, rows.length - 1)) : 0;
  const span = ctx.columns.length + (ctx.selectable ? 3 : 2);
  const focusRow = (i: number) => { setFocus(i); requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>(`tr[data-idx="${i}"]`)?.focus()); };

  const onKeyDown = (e: KeyboardEvent) => {
    const tr = e.target as HTMLElement;
    if (!rows || tr.tagName !== "TR" || !tr.dataset.idx) return; // keys inside a control belong to it
    const i = Number(tr.dataset.idx);
    const a = treeKey(rows, i, e.key);
    if (!a) return;
    e.preventDefault();
    const node = rows[i]!.node;
    if ("focus" in a) focusRow(a.focus);
    else if ("expand" in a) ctx.onToggle(a.expand);
    else if ("collapse" in a) ctx.onToggle(a.collapse);
    else if ("select" in a) { if (ctx.selectable) ctx.onPick(i, e.shiftKey); }
    else { const href = ctx.hrefOf(node); if (href) location.href = href; else if (node.children.length) ctx.onToggle(node.id); }
  };

  let body: ReactNode;
  if (error) {
    const { title, detail } = splitError(error.message);
    body = (
      <tr><td colSpan={span} role="alert" className="h-30 px-3 text-center text-muted-foreground">
        <span className="inline-flex flex-col items-center gap-2">
          <span className="inline-flex items-center gap-2"><TriangleAlert aria-hidden className="size-4 text-destructive" /><span className="text-foreground">{title}</span><Button size="xs" variant="outline" onClick={onRetry} className="max-sm:min-h-11">{SAY().retry}</Button></span>
          <details className="font-mono text-xs text-fg-subtle"><summary className="cursor-pointer">{SAY().details}</summary>{detail}</details>
        </span>
      </td></tr>
    );
  } else if (!rows) {
    body = Array.from({ length: SKELETON_ROWS }, (_, i) => (
      <tr key={i} aria-hidden className={cn("border-b", ctx.rowH)}><td colSpan={span} className="px-3"><div className="h-3 w-3/4 animate-pulse rounded-sm bg-muted" /></td></tr>
    ));
  } else if (!rows.length) {
    body = <tr><td colSpan={span} className="h-30 px-3 text-center text-muted-foreground">{empty}</td></tr>;
  } else {
    body = rows.map((r, i) => <TreeRow key={r.node.id} r={r} i={i} focused={i === at} ctx={ctx} onFocusRow={setFocus} />);
  }

  return (
    <div className="w-full">
      <table ref={ref} role="treegrid" aria-label={SAY().projects}aria-multiselectable={ctx.selectable || undefined} aria-busy={stale || undefined} onKeyDown={onKeyDown} className={cn("w-full border-collapse transition-opacity", stale && "opacity-60")}>
        <thead>
          <tr>
            {ctx.selectable && <th scope="col" className={cn(HEAD, "w-10 text-left max-sm:w-8")}>{selectAll}</th>}
            <th scope="col" className={cn(HEAD, "w-full max-w-0 text-left")}>{SAY().project}</th>
            {ctx.columns.map((c) => <Head key={c.id} c={c} sort={sort} onSort={onSort} />)}
            <th scope="col" className={cn(HEAD, "w-20 max-sm:w-9 max-sm:px-0")}><span className="sr-only">{SAY().actions}</span></th>
          </tr>
        </thead>
        <tbody>{body}</tbody>
      </table>
    </div>
  );
}
