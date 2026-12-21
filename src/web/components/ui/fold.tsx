import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn.ts";

/** A collapsed section: a 44 px summary row with a chevron that turns when open, plus hover and focus styles. Stays a native <details>,
 * so a link to a row inside can open it (settings.page.tsx). */
export function Fold({ title, className, spot, children }: { title: string; className?: string; /** `data-spot` of the body, for focus links. */ spot?: string; children: ReactNode }) {
  return (
    <details className={cn("group/fold", className)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-ring-inset [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden className="size-4 shrink-0 motion-safe:transition-transform group-open/fold:rotate-90" />{title}</summary>
      <div className="flex flex-col divide-y border-t" data-spot={spot}>{children}</div>
    </details>
  );
}
