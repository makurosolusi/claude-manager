import { useEffect, useId, useRef, type ReactNode } from "react";
import { focusInitial } from "@/lib/dialog.focus.ts";

/** Native `<dialog>` shell of the reminder dialogs: `open` is the single source of truth, Esc asks `onClose`, a backdrop click does nothing. */
export function ReminderModal({ open, title, onClose, children, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) { d.showModal(); focusInitial(d); }
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`m-auto max-h-[90vh] ${wide ? "w-[min(40rem,calc(100vw-1.5rem))]" : "w-[min(28rem,calc(100vw-1.5rem))]"} overflow-auto rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg backdrop:bg-black/50 sm:p-5`}>
      <h2 id={id} className="text-base font-semibold">{title}</h2>
      {open && children}
    </dialog>
  );
}
