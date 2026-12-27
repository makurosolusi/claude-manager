import type { ReactNode } from "react";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";

const SAY = words({ items: (n: number) => `${n} items` }, { items: (n) => `${fmtInt(n)} butir` });

export interface PanelSectionProps {
  /** Decorative picture before the title. */
  icon?: LucideIcon;
  /** Eyebrow heading ("Now", "Upcoming", "Earlier today"). */
  title: string;
  /** Item count shown after the title; omitted when undefined. */
  count?: number;
  /** One small control at the right of the heading (a link or ghost button); not shown when `collapsible`. */
  action?: ReactNode;
  /** Render as a closed-by-default disclosure, for history such as "Earlier". */
  collapsible?: boolean;
  /** With `collapsible`: start open. */
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}

const EYEBROW = "flex min-w-0 items-center gap-1.5 text-eyebrow font-medium uppercase tracking-wide text-muted-foreground";

function Heading({ icon: Icon, title, count }: { icon?: LucideIcon; title: string; count?: number }) {
  return (
    <span className={EYEBROW}>
      {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
      <span className="truncate">{title}</span>
      {count !== undefined && <span className="tabular-nums" aria-label={SAY().items(count)}>{count}</span>}
    </span>
  );
}

/** One titled block of a panel list: eyebrow title, count, optional action, then the rows (gap-1). */
export function PanelSection({ icon, title,count, action, collapsible, defaultOpen, children, className }: PanelSectionProps) {
  if (collapsible) {
    return (
      <details open={defaultOpen} className={cn("group flex flex-col", className)}>
        <summary className="focus-ring-inset flex cursor-pointer list-none items-center gap-1 rounded-sm py-1 max-sm:min-h-touch [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90 motion-safe:transition-transform motion-safe:duration-(--motion-layout)" />
          <Heading icon={icon} title={title} count={count} />
        </summary>
        <div className="mt-1 flex flex-col gap-1">{children}</div>
      </details>
    );
  }
  return (
    <section aria-label={title} className={cn("flex flex-col gap-1", className)}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="m-0 min-w-0"><Heading icon={icon} title={title} count={count} /></h3>
        {action}
      </div>
      {children}
    </section>
  );
}
