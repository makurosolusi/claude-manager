import { BellRing, CircleCheckBig, CornerDownLeft, Plus } from "lucide-react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { QUICK_EXAMPLES } from "@/lib/reminder.form.model.ts";
import type { ReminderToast } from "@/lib/reminders.actions.ts";

export const NO_REMINDERS = "No reminders yet";
export const ALL_DONE = "All done";

/** No reminders at all: what they are for, and examples that fill the quick add. */
export function RemindersEmpty({ canWrite, onExample, onAdd }: { canWrite: boolean; onExample: (text: string) => void; onAdd: () => void }) {
  return (
    <section aria-labelledby="rem-empty-h" className="flex flex-col items-center gap-5 rounded-lg border border-dashed px-4 py-10 text-center sm:px-8">
      <span aria-hidden className="inline-flex size-12 items-center justify-center rounded-full bg-muted"><BellRing className="size-6 text-muted-foreground" /></span>
      <div className="flex max-w-md flex-col gap-1.5">
        <h2 id="rem-empty-h" className="text-lg font-semibold">{NO_REMINDERS}</h2>
        <p className="text-sm text-muted-foreground">Write a task and a time in plain words. claude-manager tells you when it is due, here and at the start of your next session. Managers can leave you reminders too.</p>
      </div>
      {canWrite && (
        <>
          <ul aria-label="Examples" className="flex w-full max-w-md flex-col gap-2 text-left">
            {QUICK_EXAMPLES.map((x) => (
              <li key={x}>
                <button type="button" onClick={() => onExample(x)} className="flex min-h-11 w-full items-center gap-2 rounded-md border bg-card px-3 text-sm outline-hidden hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <span className="flex-1">{x}</span><CornerDownLeft aria-hidden className="size-3.5 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
          <Button variant="outline" className="max-sm:min-h-11" onClick={onAdd}><Plus aria-hidden />Add with all options</Button>
        </>
      )}
    </section>
  );
}

/** Nothing open: a calm "all done" (the Done section stays below it). */
export function AllDone({ filtered }: { filtered: boolean }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center">
      <CircleCheckBig aria-hidden className="size-7 text-tone-success-fg" />
      <p className="font-medium">{filtered ? "Nothing matches these filters" : ALL_DONE}</p>
      <p className="text-sm text-muted-foreground">{filtered ? "Clear a filter to see more." : "Nothing is waiting for you. Add one above when something comes up."}</p>
    </div>
  );
}

/** Floating result of a change, with Undo when it can be taken back; `lifted` keeps it above the selection bar. */
export function ReminderToastBar({ toast, onClose, lifted }: { toast: ReminderToast | null; onClose: () => void; lifted?: boolean }) {
  if (!toast) return null;
  return (
    <div className={`fixed inset-x-4 ${lifted ? "bottom-24" : "bottom-4"} z-50 sm:left-auto sm:w-96 [&>div]:bg-card [&>div]:shadow-lg`}>
      <NoticeBar tone="success" onClose={onClose}>
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate">{toast.text}</p>
          {toast.undo && <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => { toast.undo!(); onClose(); }}>Undo</Button>}
        </div>
      </NoticeBar>
    </div>
  );
}
