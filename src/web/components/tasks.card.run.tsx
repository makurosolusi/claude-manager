import { Bot } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { fmtDuration } from "@/lib/format.ts";
import type { RunOutcome, TaskListItem } from "../../tasks/tasks.types.ts";

const OUTCOME_TONE: Record<RunOutcome, ToneKey> = { verified: "success", unverified: "warning", partial: "warning", failed: "danger", stalled: "danger", stopped: "neutral" };

/** The "worker · model · elapsed" line and outcome chip of a card's newest run; nothing when the task has no run. */
export function RunLine({ t, now }: { t: Pick<TaskListItem, "lastRun">; now: number }) {
  const r = t.lastRun;
  if (!r) return null;
  const who = [r.name ?? r.role, r.model].filter(Boolean).join(" · ");
  const elapsed = fmtDuration(Math.max(0, (r.endedAt ?? now) - r.startedAt));
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <Bot aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{who}</span>
      <span className="tabular-nums">{r.endedAt == null ? `running ${elapsed}` : elapsed}</span>
      {r.outcome && <ToneBadge tone={OUTCOME_TONE[r.outcome]}>{r.outcome}</ToneBadge>}
    </span>
  );
}
