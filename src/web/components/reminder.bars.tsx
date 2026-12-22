import { AlarmClock, BellRing, Check, Trash2, X } from "lucide-react";
import { SnoozeMenu } from "@/components/reminder.snooze.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { Z } from "@/lib/layers.ts";
import { Portal } from "@/components/ui/portal.tsx";

type Snooze = (at: string, label: string) => void;

/** "3 reminders are due" with Snooze all and Mark all done; nothing when none are due. */
export function DueBanner({ count, canWrite, busy, onSnooze, onDone }: { count: number; canWrite: boolean; busy: boolean; onSnooze: Snooze; onDone: () => void }) {
  if (!count) return null;
  return (
    <section aria-label="Due reminders" className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2", TONE_CLASSES.warning.badge)}>
      <BellRing aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 text-sm font-medium">{count === 1 ? "1 reminder is due" : `${count} reminders are due`}</p>
      {canWrite && (
        <div className="flex gap-2 max-sm:w-full max-sm:flex-wrap">
          <SnoozeMenu label="Snooze all due" onPick={onSnooze}
            trigger={(t) => <Button size="sm" variant="outline" disabled={busy} className="max-sm:min-h-11 max-sm:flex-1" {...t}><AlarmClock aria-hidden />Snooze all</Button>} />
          <Button size="sm" disabled={busy} className="max-sm:min-h-11 max-sm:flex-1" onClick={onDone}><Check aria-hidden />Mark all done</Button>
        </div>
      )}
    </section>
  );
}

/** At the bottom, above the bar of a running recording (recording.bar.tsx). */
export const BULK_BAR_PLACE = "fixed inset-x-3 bottom-[calc(0.75rem+var(--rec-bar,0px))]";

/** The bar over a selection: Complete, Snooze, Delete and Clear; it floats at the bottom so it stays in reach on a phone. */
export function BulkBar({ count, canWrite, busy, onComplete, onSnooze, onDelete, onClear }: {
  count: number; canWrite: boolean; busy: boolean; onComplete: () => void; onSnooze: Snooze; onDelete: () => void; onClear: () => void;
}) {
  if (!count) return null;
  return (
    <Portal>
    <div role="toolbar" aria-label={`${plural(count, "reminder")} selected`}
      className={`${BULK_BAR_PLACE} ${Z.overlay} mx-auto flex max-w-xl items-center gap-1 rounded-xl border bg-popover p-1.5 pl-3 text-popover-foreground shadow-lg pb-[max(0.375rem,env(safe-area-inset-bottom))]`}>
      <p aria-live="polite" className="mr-auto text-sm font-medium tabular-nums">{plural(count, "selected", "selected")}</p>
      {canWrite && <>
        <Button size="sm" variant="ghost" disabled={busy} className="max-sm:min-h-11" onClick={onComplete}><Check aria-hidden /><span className="max-sm:sr-only">Complete</span></Button>
        <SnoozeMenu label="Snooze selected" onPick={onSnooze}
          trigger={(t) => <Button size="sm" variant="ghost" disabled={busy} className="max-sm:min-h-11" {...t}><AlarmClock aria-hidden /><span className="max-sm:sr-only">Snooze</span></Button>} />
        <Button size="sm" variant="ghost" disabled={busy} className="text-tone-danger-fg max-sm:min-h-11" onClick={onDelete}><Trash2 aria-hidden /><span className="max-sm:sr-only">Delete</span></Button>
      </>}
      <Button size="icon-sm" variant="ghost" aria-label="Clear selection (Esc)" title="Clear selection (Esc)" className="max-sm:size-11" onClick={onClear}><X aria-hidden /></Button>
    </div>
    </Portal>
  );
}
