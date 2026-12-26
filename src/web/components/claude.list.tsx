import { useState, type ReactNode } from "react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { PAGE_SAY } from "@/lib/claude.page.words.ts";

/** One row of a ClaudeList; every slot but `id` and `name` is optional. */
export interface ClaudeListItem {
  id: string;
  /** Plain-text name: the row heading, truncated with the full text in a tooltip. */
  name: string;
  /** Extra inline content after the name (a badge, a path); kept on the heading line. */
  nameExtra?: ReactNode;
  /** Secondary line under the name. */
  meta?: ReactNode;
  /** Clamped to 2 lines with "Show more" when long. */
  description?: string | null;
  /** Badges or a switch. */
  status?: ReactNode;
  /** Buttons or a ClaudeRowMenu. */
  actions?: ReactNode;
}

/** Above this many characters a description offers "Show more" (SSR can't measure the clamp). */
export const CLAMP_CHARS = 140;
const GRID = "md:grid md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,auto)_auto] md:items-start md:gap-4";

/** A description clamped to two lines, with a "Show more" / "Show less" toggle when it is long. */
export function Clamp({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > CLAMP_CHARS;
  return (
    <div className="min-w-0 text-sm text-muted-foreground">
      <p className={cn("break-words", long && !open && "line-clamp-2")}>{text}</p>
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-11 text-xs text-foreground underline-offset-2 hover:underline md:min-h-0">
          {open ? PAGE_SAY().showLess : PAGE_SAY().showMore}
        </button>
      )}
    </div>
  );
}

/**
 * Responsive list: a column grid from 768px, stacked cards below (never horizontal scroll). Each row is a list item
 * headed by its name (`<h3>` by default), so screen readers can jump row to row.
 */
export function ClaudeList({ items, label, heading = "h3", empty }: { items: ClaudeListItem[]; label: string; heading?: "h3" | "h4"; empty?: ReactNode }) {
  if (!items.length) return <p className="py-4 text-sm text-muted-foreground">{empty ?? PAGE_SAY().empty}</p>;
  const H = heading;
  return (
    <ul aria-label={label} className="flex flex-col gap-2 md:gap-1">
      {items.map((it) => (
        <li key={it.id} className={cn("flex min-w-0 flex-col gap-2 rounded-md bg-foreground/[0.04] p-3 md:bg-transparent md:px-2 md:py-2.5 md:hover:bg-foreground/[0.04]", GRID)}>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <H className="min-w-0 text-sm font-medium">
                <Tooltip content={it.name} className="max-w-full">
                  <span className="block break-words">{it.name}</span>
                </Tooltip>
              </H>
              {it.nameExtra}
            </div>
            {it.meta != null && <div className="min-w-0 text-xs break-words text-muted-foreground">{it.meta}</div>}
          </div>
          <div className="min-w-0">{it.description ? <Clamp text={it.description} /> : null}</div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">{it.status}</div>
          <div className="flex items-center gap-1.5 md:justify-end">{it.actions}</div>
        </li>
      ))}
    </ul>
  );
}
