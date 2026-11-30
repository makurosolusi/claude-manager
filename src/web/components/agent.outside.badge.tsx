import { FolderOpen } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { OUTSIDE_BADGE, type OutsideView, outsideLine } from "@/lib/agent.outside.ts";
import { cn } from "@/lib/cn.ts";

/** Small "Outside access" badge for a list row; render it only when the row has outside paths. Paths stay on the detail page. */
export function OutsideBadge({ view }: { view: OutsideView }) {
  return (
    <span title={`Outside the project: ${outsideLine(view.globs)}${view.notApplied ? `. ${view.notApplied}` : ""}`} className="inline-flex min-w-0 shrink-0">
      <ToneBadge tone="warning" icon={FolderOpen} className={cn(!view.applied && "opacity-60")}>{OUTSIDE_BADGE}</ToneBadge>
    </span>
  );
}
