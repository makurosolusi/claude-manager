import { AlarmClock, BellRing, Check, Trash2, X } from "lucide-react";
import { SnoozeMenu } from "@/components/reminder.snooze.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { Z } from "@/lib/layers.ts";
import { Portal } from "@/components/ui/portal.tsx";

type Snooze = (at: string, label: string) => void;

const SAY = words(
  {
    due: "Due reminders", dueCount: (n: number) => (n === 1 ? "1 reminder is due" : `${n} reminders are due`), snoozeDue: "Snooze all due", snoozeAll: "Snooze all", doneAll: "Mark all done",
    picked: (n: number) => `${plural(n, "reminder")} selected`, count: (n: number) => plural(n, "selected", "selected"), complete: "Complete", snoozeSelected: "Snooze selected", snooze: "Snooze", del: "Delete", clear: "Clear selection (Esc)",
  },
  {
    due: "Pengingat jatuh tempo", dueCount: (n) => `${fmtInt(n)} pengingat jatuh tempo`, snoozeDue: "Tunda semua yang jatuh tempo", snoozeAll: "Tunda semua", doneAll: "Tandai semua selesai",
    picked: (n) => `${fmtInt(n)} pengingat dipilih`, count: (n) => `${fmtInt(n)} dipilih`, complete: "Selesaikan", snoozeSelected: "Tunda yang dipilih", snooze: "Tunda", del: "Hapus", clear: "Kosongkan pilihan (Esc)",
  },
);

/** "3 reminders are due" with Snooze all and Mark all done; nothing when none are due. */
export function DueBanner({ count, canWrite, busy, onSnooze, onDone }: { count: number; canWrite: boolean; busy: boolean; onSnooze: Snooze; onDone: () => void }) {
  if (!count) return null;
  const t = SAY();
  return (
    <section aria-label={t.due} className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2", TONE_CLASSES.warning.badge)}>
      <BellRing aria-hidden className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 text-sm font-medium">{t.dueCount(count)}</p>
      {canWrite && (
        <div className="flex gap-2 max-sm:w-full max-sm:flex-wrap">
          <SnoozeMenu label={t.snoozeDue} onPick={onSnooze}
            trigger={(menu) => <Button size="sm" variant="outline" disabled={busy} className="max-sm:min-h-11 max-sm:flex-1" {...menu}><AlarmClock aria-hidden />{t.snoozeAll}</Button>} />
          <Button size="sm" disabled={busy} className="max-sm:min-h-11 max-sm:flex-1" onClick={onDone}><Check aria-hidden />{t.doneAll}</Button>
        </div>
      )}
    </section>
  );
}

/** The bar over a selection: Complete, Snooze, Delete and Clear; it floats at the bottom so it stays in reach on a phone. */
export function BulkBar({ count, canWrite, busy, onComplete, onSnooze, onDelete, onClear }: {
  count: number; canWrite: boolean; busy: boolean; onComplete: () => void; onSnooze: Snooze; onDelete: () => void; onClear: () => void;
}) {
  if (!count) return null;
  const t = SAY();
  return (
    <Portal>
    <div role="toolbar" aria-label={t.picked(count)}
      className={`fixed inset-x-3 bottom-[calc(0.75rem+var(--status-bar))] ${Z.overlay} mx-auto flex max-w-xl items-center gap-1 rounded-xl border bg-popover p-1.5 pl-3 text-popover-foreground shadow-lg pb-[max(0.375rem,env(safe-area-inset-bottom))]`}>
      <p aria-live="polite" className="mr-auto text-sm font-medium tabular-nums">{t.count(count)}</p>
      {canWrite && <>
        <Button size="sm" variant="ghost" disabled={busy} className="max-sm:min-h-11" onClick={onComplete}><Check aria-hidden /><span className="max-sm:sr-only">{t.complete}</span></Button>
        <SnoozeMenu label={t.snoozeSelected} onPick={onSnooze}
          trigger={(menu) => <Button size="sm" variant="ghost" disabled={busy} className="max-sm:min-h-11" {...menu}><AlarmClock aria-hidden /><span className="max-sm:sr-only">{t.snooze}</span></Button>} />
        <Button size="sm" variant="ghost" disabled={busy} className="text-tone-danger-fg max-sm:min-h-11" onClick={onDelete}><Trash2 aria-hidden /><span className="max-sm:sr-only">{t.del}</span></Button>
      </>}
      <Button size="icon-sm" variant="ghost" aria-label={t.clear} title={t.clear} className="max-sm:size-11" onClick={onClear}><X aria-hidden /></Button>
    </div>
    </Portal>
  );
}
