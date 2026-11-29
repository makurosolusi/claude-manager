import { Hammer } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { doingTheWork, selfWorkText, SELF_WORK_TIP, type SelfWork } from "@/lib/selfwork.ts";

/** One line of a session's own tool use, plus an amber "Doing the work itself" badge when it edits and runs more than it delegates. */
export function SelfWorkMeter({ work }: { work: SelfWork | undefined }) {
  if (!work) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span>{selfWorkText(work)}</span>
      {doingTheWork(work) && (
        <Tooltip content={SELF_WORK_TIP} focusable className="max-sm:min-h-11 max-sm:items-center">
          <ToneBadge tone="warning" icon={Hammer}>Doing the work itself</ToneBadge>
        </Tooltip>
      )}
    </span>
  );
}
