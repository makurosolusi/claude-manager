import { Bot } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { fmtDuration } from "@/lib/format.ts";
import { OUTCOME_ICON } from "@/lib/icon.map.ts";
import type { RunOutcome, TaskListItem } from "../../tasks/tasks.types.ts";
import { words } from "../../lang/lang.ts";

const OUTCOME_TONE: Record<RunOutcome, ToneKey> = { verified: "success", unverified: "warning", partial: "warning", failed: "danger", stalled: "danger", stopped: "neutral" };

export const RUN_SAY = words(
  {
    running: (t: string) => `running ${t}`,
    outcome: { verified: "verified", unverified: "unverified", partial: "partial", failed: "failed", stalled: "stalled", stopped: "stopped" } as Record<RunOutcome, string>,
  },
  {
    running: (t) => `berjalan ${t}`,
    outcome: { verified: "terverifikasi", unverified: "belum diperiksa", partial: "sebagian", failed: "gagal", stalled: "macet", stopped: "dihentikan" },
  },
);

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
      <span className="tabular-nums">{r.endedAt == null ? RUN_SAY().running(elapsed) : elapsed}</span>
      {r.outcome && <ToneBadge tone={OUTCOME_TONE[r.outcome]} icon={OUTCOME_ICON[r.outcome]}>{RUN_SAY().outcome[r.outcome]}</ToneBadge>}
    </span>
  );
}
