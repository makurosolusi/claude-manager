import { useEffect, useId, useRef, type ReactNode } from "react";
import { focusInitial } from "@/lib/dialog.focus.ts";

/**
 * Native `<dialog>` shell of the reminder dialogs: `open` is the single source of truth, Esc asks `onClose`, a backdrop click
 * does nothing. Centred from `sm`; a bottom sheet on phones.
 */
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
      className={`m-auto max-h-[90vh] ${wide ? "sm:w-[min(40rem,calc(100vw-1.5rem))]" : "sm:w-[min(32rem,calc(100vw-1.5rem))]"} overflow-auto rounded-lg border border-border bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-card-foreground shadow-lg backdrop:bg-black/50 max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none motion-safe:max-sm:transition-transform motion-safe:max-sm:starting:open:translate-y-full sm:p-5`}>
      <h2 id={id} className="text-base font-semibold">{title}</h2>
      {open && children}
    </dialog>
  );
}
