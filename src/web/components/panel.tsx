import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { Z } from "@/lib/layers.ts";

/**
 * Titled card shared by every page section: muted 13px title, optional count and right-aligned action. `stickyHead` keeps the title
 * row at the top of the nearest scrolling ancestor while a long body scrolls under it.
 * `lead`: the title is a question the body answers, so it reads as strongly as the titles inside.
 */
export function Panel({ icon: Icon, title, count, action, className, stickyHead, lead, children }: { icon?: LucideIcon; title: string; count?: number; action?: ReactNode; className?: string; stickyHead?: boolean; lead?: boolean; children: ReactNode }) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-3 rounded-lg bg-card p-gutter shadow-raised [--table-bg:var(--card)]", className)}>
      <div className={cn("flex items-center justify-between gap-3", stickyHead && `sticky top-0 ${Z.sticky} -mx-gutter -mt-gutter rounded-t-lg bg-card px-gutter pt-gutter pb-2`)}>
        <h2 className={cn(lead ? "text-sm font-medium text-foreground" : "text-[13px] font-medium text-muted-foreground", Icon && "flex min-w-0 items-center gap-1.5")}>
          {Icon ? <><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0">{title}</span></> : title}
          {count !== undefined && <span className={cn("tabular-nums text-fg-subtle", !Icon && "ml-1.5")}>{fmtInt(count)}</span>}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}
