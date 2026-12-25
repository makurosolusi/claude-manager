import { Hammer } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { doingTheWork, selfWorkBadge, selfWorkText, selfWorkTip, type SelfWork } from "@/lib/selfwork.ts";

/** One line of a session's own tool use, plus an amber "Doing the work itself" badge when it edits and runs more than it delegates. */
export function SelfWorkMeter({ work }: { work: SelfWork | undefined }) {
  const text = work ? selfWorkText(work) : "";
  if (!work || !text) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span>{text}</span>
      {doingTheWork(work) && (
        <Tooltip content={selfWorkTip()} focusable className="max-sm:min-h-11 max-sm:items-center">
          <ToneBadge tone="warning" icon={Hammer}>{selfWorkBadge()}</ToneBadge>
        </Tooltip>
      )}
    </span>
  );
}
