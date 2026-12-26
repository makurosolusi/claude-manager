// The state of a thing as a round tinted badge. Words beside it always say the state, so screen readers skip it. It knows nothing
// of requests or tasks.
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";

/** `work`: happening now (an arc turns round the edge). `nudge`: waits for him (moves briefly on appearing). The movement is in act.css. */
export type StateMotion = "work" | "nudge";

export function StateBadge({ tone, Icon, motion, size = "md" }: { tone: ToneKey; Icon: LucideIcon; motion?: StateMotion; size?: "sm" | "md" }) {
  return (
    <span aria-hidden data-motion={motion} className={cn("state-badge relative inline-flex shrink-0 items-center justify-center rounded-full border", size === "md" ? "size-7" : "size-5", TONE_CLASSES[tone].badge)}>
      <Icon className={size === "md" ? "size-3.5" : "size-3"} />
      {motion === "work" && (
        <svg viewBox="0 0 28 28" fill="none" className="state-arc absolute -top-px -left-px size-[calc(100%+2px)]">
          <circle cx="14" cy="14" r="13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" pathLength="100" strokeDasharray="28 72" />
        </svg>
      )}
    </span>
  );
}
