import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn.ts";

/** A borderless inline disclosure: a quiet summary line with a chevron that turns when open. */
export function QuietFold({ title, open, className, children }: { title: string; open?: boolean; className?: string; children: ReactNode }) {
  return (
    <details open={open || undefined} className={cn("group/quiet min-w-0", className)}>
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground focus-ring-inset md:min-h-0 [&::-webkit-details-marker]:hidden">
        {title}<ChevronDown aria-hidden className="size-4 shrink-0 motion-safe:transition-transform group-open/quiet:rotate-180" />
      </summary>
      <div className="mt-2 flex flex-col gap-3">{children}</div>
    </details>
  );
}
