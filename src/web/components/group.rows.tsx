import { useId, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { Column } from "@/components/data.table.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";

const SKELETON_ROWS = 3;

/** One collapsible group: header label + count, subtotals per column id, its rows and an optional footer. */
export interface GroupSpec<T> {
  key: string;
  label: ReactNode;
  count: number; // rows in the WHOLE group, not one page
  totals: Partial<Record<string, ReactNode>>;
  open: boolean;
  onToggle(): void;
  rows: T[] | undefined; // undefined + open = skeleton rows
  footer?: ReactNode;
  /** Control placed right after the toggle (a sibling, so a link is valid HTML); absent = header renders as before. */
  action?: ReactNode;
  /** The label already says the count: no count pill. */
  hideCount?: boolean;
  /** Set (even to null) when the name needs the header on a phone: the count and `action` leave it, and this shows in the open group instead. */
  phoneBelow?: ReactNode;
}

interface GroupRowsProps<T> {
  spec: GroupSpec<T>;
  columns: Column<T>[];
  /** Index of the primary column, which holds the toggle button. */
  primary: number;
  /** Index of the column that takes the leftover width. */
  fill: number;
  rowH: string;
  renderRow: (r: T) => ReactNode;
  cellClass: (c: Column<T>) => string;
}

/** A `<tbody>` holding a group header row (button with aria-expanded) followed by its rows when open. */
export function GroupRows<T>({ spec: g, columns, primary, rowH, renderRow, cellClass, fill }: GroupRowsProps<T>) {
  const id = `${useId()}-${g.key.replace(/\W/g, "_")}`;
  const Chevron = g.open ? ChevronDown : ChevronRight;
  // A table with a checkbox column keeps the group's box there, under the others, instead of after the label.
  const boxed = !!g.action && columns.some((c) => c.id === "select");
  const tight = g.phoneBelow !== undefined;
  return (
    <tbody id={id}>
      <tr className="h-9 max-sm:h-11 border-b bg-muted/40">
        {columns.map((c, i) => (
          <td key={c.id} className={cn("px-3 text-[13px]", cellClass(c), i === fill && "w-full max-w-0")}>
            {i === primary ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-expanded={g.open}
                  aria-controls={id}
                  onClick={g.onToggle}
                  className={cn("flex min-w-0 items-center gap-2 max-sm:min-h-11 rounded-sm text-left font-medium outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring", !g.action && "w-full")}
                >
                  <span className="sr-only">Subtotal </span>
                  <Chevron aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{g.label}</span>
                  {!g.hideCount && <span className={cn("rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums", tight && "max-sm:hidden")}>{fmtInt(g.count)}</span>}
                </button>
                {!boxed && g.action && <span className={cn("contents", tight && "max-sm:hidden")}>{g.action}</span>}
              </div>
            ) : boxed && c.id === "select" ? g.action : (
              g.totals[c.id] !== undefined && (
                <span className="font-semibold">{g.totals[c.id]}</span>
              )
            )}
          </td>
        ))}
      </tr>
      {g.open && !g.rows && Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <tr key={i} aria-hidden className={cn("border-b", rowH)}>
          {columns.map((c) => (
            <td key={c.id} className="px-3"><div className={cn("h-3 animate-pulse rounded-sm bg-muted", c.align === "right" ? "ml-auto w-12" : "w-3/4")} /></td>
          ))}
        </tr>
      ))}
      {g.open && g.rows?.map(renderRow)}
      {g.open && g.phoneBelow && (
        <tr className="border-b sm:hidden">
          <td colSpan={columns.length} className="px-3 pl-8 text-xs">{g.phoneBelow}</td>
        </tr>
      )}
      {g.open && g.footer && (
        <tr className="border-b">
          <td colSpan={columns.length} className="h-9 px-3 pl-8 text-xs text-muted-foreground">{g.footer}</td>
        </tr>
      )}
    </tbody>
  );
}
