import { PRESENCE, type Presence } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import type { RowStatus } from "@/lib/managers.status.ts";

/** Props of the one status pill for managers and agents. */
export interface StatusPillProps {
  /** A manager's `managerStatus(...)`, or an agent's presence. */
  status: RowStatus | Presence;
  /** Replaces the label while an action runs ("Stopping…"). */
  pending?: string;
  /** `dot` = dot and label only (dense rows, same look as StatusDot); `pill` (default) adds the tinted capsule. */
  variant?: "pill" | "dot";
  className?: string;
}

/** Status in one vocabulary: a coloured dot (pulsing while working) and the label; the label carries the meaning, colour repeats it. */
export function StatusPill({ status, pending, variant = "pill", className }: StatusPillProps) {
  const s = typeof status === "string" ? { ...PRESENCE[status], working: status === "working" } : { label: status.label, tone: status.tone, working: status.key === "working" };
  return (
    <span className={cn("inline-flex w-fit items-center gap-1.5 text-sm font-medium whitespace-nowrap", variant === "pill" && cn("h-6 rounded-full border px-2 text-xs", TONE_CLASSES[s.tone].badge), className)}>
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TONE_CLASSES[s.tone].dot, s.working && "motion-safe:animate-pulse")} />
      {pending ?? s.label}
    </span>
  );
}
