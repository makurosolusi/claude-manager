import { Monitor } from "lucide-react";
import type { WindowGap } from "../../server/windows.api.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { gapSentence } from "@/lib/windows.rows.ts";

/** One stretch without a dashboard window: information, so no tone, badge or action. */
export function WindowRow({ gap }: { gap: WindowGap }) {
  return (
    <li className="flex items-start gap-3 py-2.5 text-sm">
      <Monitor aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 break-words text-muted-foreground">{gapSentence(gap)}</span>
      <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={gap.to} /></span>
    </li>
  );
}
