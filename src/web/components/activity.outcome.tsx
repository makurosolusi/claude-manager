import { CircleAlert, CircleCheck, CircleStop, FileDiff } from "lucide-react";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { cn } from "@/lib/cn.ts";
import type { Outcome } from "@/lib/workspace.turn.ts";

/** The ended turn's icon and tone: a green check only when it really finished. */
export const ENDED: Record<Outcome, { icon: typeof CircleCheck; tone: string; word?: string }> = {
  done: { icon: CircleCheck, tone: "text-tone-success-fg" },
  stopped: { icon: CircleStop, tone: "text-muted-foreground", word: "Stopped" },
  failed: { icon: CircleAlert, tone: "text-tone-danger-fg", word: "Ended with an error" },
};

/** After a turn: how it ended, its one-line summary, what changed and a button to the Changes view; nothing is shown that the page does not know. */
export function TurnOutcome({ outcome, summary, changes, onOpenChanges }: { outcome: Outcome; summary?: string; changes: { text: string; entryId: string } | null; onOpenChanges: (entryId: string) => void }) {
  const end = ENDED[outcome];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums">
      <span className="flex min-w-0 items-center gap-1.5">
        <end.icon aria-hidden className={cn("size-4 shrink-0", end.tone)} />
        <span className="truncate">{end.word && <span className={cn("font-medium", end.tone)}>{end.word}{summary && " · "}</span>}{summary}</span>
      </span>
      {changes && (
        <>
          <span aria-hidden>·</span>
          <span className="text-foreground">{changes.text}</span>
          <button type="button" onClick={() => onOpenChanges(changes.entryId)} className={cn("inline-flex min-h-8 items-center gap-1 rounded-full border bg-background px-2.5 text-foreground max-sm:min-h-11", CHIP_CLICKABLE)}>
            <FileDiff aria-hidden className="size-3.5 text-muted-foreground" />View changes
          </button>
        </>
      )}
    </div>
  );
}
