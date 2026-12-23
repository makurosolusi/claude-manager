import { BellRing, CircleCheckBig, CornerDownLeft, Plus } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { QUICK_EXAMPLES } from "@/lib/reminder.form.model.ts";
import type { ReminderToast } from "@/lib/reminders.actions.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    none: "No reminders yet", done: "All done", what: "Write a task and a time in plain words. claude-manager tells you when it is due, here and at the start of your next session. Managers can leave you reminders too.",
    examples: "Examples", add: "Add with all options", filtered: "Nothing matches these filters", clear: "Clear a filter to see more.", waiting: "Nothing is waiting for you. Add one above when something comes up.", undo: "Undo",
  },
  {
    none: "Belum ada pengingat", done: "Semua selesai", what: "Tulis tugas dan waktunya dengan kalimat biasa. claude-manager memberi tahu saat jatuh tempo, di sini dan di awal sesi Anda berikutnya. Manager juga bisa meninggalkan pengingat untuk Anda.",
    examples: "Contoh", add: "Tambah dengan semua opsi", filtered: "Tidak ada yang cocok dengan saringan ini", clear: "Kosongkan saringan untuk melihat lebih banyak.", waiting: "Tidak ada yang menunggu Anda. Tambahkan di atas kalau ada.", undo: "Batalkan",
  },
);
/** The English of the empty page's heading. */
export const NO_REMINDERS = SAY("en").none;

/** No reminders at all: what they are for, and examples that fill the quick add. */
export function RemindersEmpty({ canWrite, onExample, onAdd }: { canWrite: boolean; onExample: (text: string) => void; onAdd: () => void }) {
  const t = SAY();
  return (
    <section aria-labelledby="rem-empty-h" className="flex flex-col items-center gap-5 rounded-lg border border-dashed px-4 py-10 text-center sm:px-8">
      <span aria-hidden className="inline-flex size-12 items-center justify-center rounded-full bg-muted"><BellRing className="size-6 text-muted-foreground" /></span>
      <div className="flex max-w-md flex-col gap-1.5">
        <h2 id="rem-empty-h" className="text-lg font-semibold">{t.none}</h2>
        <p className="text-sm text-muted-foreground">{t.what}</p>
      </div>
      {canWrite && (
        <>
          <ul aria-label={t.examples} className="flex w-full max-w-md flex-col gap-2 text-left">
            {QUICK_EXAMPLES.map((x) => (
              <li key={x}>
                <button type="button" onClick={() => onExample(x)} className="flex min-h-11 w-full items-center gap-2 rounded-md border bg-card px-3 text-sm outline-hidden hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <span className="flex-1">{x}</span><CornerDownLeft aria-hidden className="size-3.5 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
          <Button variant="outline" className="max-sm:min-h-11" onClick={onAdd}><Plus aria-hidden />{t.add}</Button>
        </>
      )}
    </section>
  );
}

/** Nothing open: a calm "all done" (the Done section stays below it). */
export function AllDone({ filtered }: { filtered: boolean }) {
  return (
    <EmptyState icon={CircleCheckBig} title={filtered ? SAY().filtered : SAY().done}
      line={filtered ? SAY().clear : SAY().waiting} />
  );
}

/** Result of a change in the shared toast stack, with Undo when it can be taken back. */
export function ReminderToastBar({ toast, onClose }: { toast: ReminderToast | null; onClose: () => void }) {
  if (!toast) return null;
  return (
    <Toast tone="success" onClose={onClose}>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate">{toast.text}</p>
        {toast.undo && <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => { toast.undo!(); onClose(); }}>{SAY().undo}</Button>}
      </div>
    </Toast>
  );
}
