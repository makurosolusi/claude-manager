import { CircleCheck, CircleStop, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { actOfPresence, type Act } from "@/lib/act.ts";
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
  /** `dot` = mark and label only (dense rows, same look as StatusDot); `pill` (default) adds the tinted capsule. */
  variant?: "pill" | "dot";
  /** `false` where the face beside it already carries the activity. */
  mark?: boolean;
  className?: string;
}

/** The activity a status stands for. */
export function actOfStatus(status: RowStatus | Presence): Act {
  if (typeof status === "string") return actOfPresence(status);
  if (status.tone === "danger") return "failed";
  if (status.key === "working" || status.key === "starting") return "think";
  if (status.key === "needs_you" || status.key === "stuck") return "you";
  if (status.key === "paused" || status.key === "stopped") return "paused";
  // An idle manager toned "info" still waits for something: its helpers or a timer.
  if (status.key !== "idle") return "asleep";
  return status.tone === "info" ? "helpers" : "idle";
}

/** A chat that is over has its own picture: no activity stands for it. A stop by an error keeps the failed one. */
const overIcon = (status: RowStatus | Presence): LucideIcon | null => {
  if (typeof status === "string" || status.tone === "danger") return null;
  return status.key === "ended" ? CircleCheck : status.key === "stopped" ? CircleStop : null;
};

/** The picture of a status: its own `icon`, else that of a chat that is over, else its activity. */
export function StatusMark({ status, size = 12, className }: { status: RowStatus | Presence; size?: 12 | 14; className?: string }) {
  const row = typeof status === "string" ? undefined : status;
  const Icon = row?.icon ?? overIcon(status);
  if (!Icon) return <ActMark act={row?.act ?? actOfStatus(status)} size={size} className={className} />;
  return <Icon aria-hidden className={cn("shrink-0", size === 14 ? "size-3.5" : "size-3", TONE_CLASSES[row!.tone].text, className)} />;
}

/** Status in one vocabulary: the activity picture and the label; the label carries the meaning, picture and colour repeat it. */
export function StatusPill({ status, pending, variant = "pill", mark = true, className }: StatusPillProps) {
  const s = typeof status === "string" ? PRESENCE[status] : status;
  return (
    <span className={cn("inline-flex w-fit items-center gap-1.5 text-sm font-medium whitespace-nowrap", variant === "pill" && cn("h-6 rounded-full px-2 text-xs", TONE_CLASSES[s.tone].badge), className)}>
      {mark && <StatusMark status={status} />}
      {pending ?? s.label}
    </span>
  );
}
