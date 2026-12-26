import { type ReactNode, useId } from "react";
import { ChevronRight } from "lucide-react";
import { RelativeTime } from "@/components/relative.time.tsx";
import { cn } from "@/lib/cn.ts";
import type { RowText } from "@/lib/activity.sentence.ts";

export interface ActivityRowProps extends RowText {
  icon: ReactNode;
  at: string;
  open: boolean;
  onToggle: () => void;
  /** What opens under the row; mounted only while open. */
  children: ReactNode;
}

/** One event on one line (two on a phone). The whole row is the button that opens it in place. */
export function ActivityRow({ icon, name, what, meta, at, open, onToggle, children }: ActivityRowProps) {
  const id = useId();
  const clip = open ? "[overflow-wrap:anywhere]" : "truncate";
  return (
    <li>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={open ? id : undefined}
        className="focus-ring-inset flex min-h-11 w-full items-start gap-2 rounded-md py-1.5 text-left text-sm hover:bg-accent sm:min-h-9 sm:items-center">
        <ChevronRight aria-hidden className={cn("mt-1 size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform sm:mt-0", open && "rotate-90")} />
        <span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-baseline sm:gap-2">
          {name && <span className={cn("font-medium sm:max-w-[30%] sm:shrink-0", clip)}>{name}</span>}
          {/* On a phone one line holds too little of the sentence, so it gets two. */}
          <span className={cn("min-w-0", open ? clip : "max-sm:line-clamp-2 max-sm:[overflow-wrap:anywhere] sm:truncate")}>{what}</span>
          {meta.length > 0 && <span className={cn("text-xs text-muted-foreground tabular-nums sm:max-w-[35%] sm:shrink-0", clip)}>{meta.join(" · ")}</span>}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={at || null} clock /></span>
      </button>
      {open && <div id={id} className="mb-3 ml-5 flex flex-col gap-3 sm:ml-12">{children}</div>}
    </li>
  );
}
