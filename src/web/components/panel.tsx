import type { ReactNode } from "react";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { Z } from "@/lib/layers.ts";

/**
 * Titled card shared by every page section: muted 13px title, optional count and right-aligned action. `stickyHead` keeps the title
 * row at the top of the nearest scrolling ancestor while a long body scrolls under it.
 */
export function Panel({ title, count, action, className, stickyHead, children }: { title: string; count?: number; action?: ReactNode; className?: string; stickyHead?: boolean; children: ReactNode }) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-gutter shadow-raised [--table-bg:var(--card)]", className)}>
      <div className={cn("flex items-center justify-between gap-3", stickyHead && `sticky top-0 ${Z.sticky} -mx-gutter -mt-gutter rounded-t-lg bg-card px-gutter pt-gutter pb-2`)}>
        <h2 className="text-[13px] font-medium text-muted-foreground">
          {title}
          {count !== undefined && <span className="ml-1.5 tabular-nums text-fg-subtle">{fmtInt(count)}</span>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}
