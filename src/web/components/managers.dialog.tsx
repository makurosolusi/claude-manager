import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { focusInitial } from "@/lib/dialog.focus.ts";

export const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Modal on native `<dialog>`; children mount only while open so each opening starts from a clean form. Esc and the X close it. */
export function Modal({ open, title, onClose, children, wide }: { open: boolean; title: string; onClose: () => void; children: ReactNode; /** 44rem instead of 32rem, for pickers. */ wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      focusInitial(d);
    } else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`m-auto max-h-[calc(100dvh-2rem)] ${wide ? "w-[min(44rem,calc(100vw-2rem))]" : "w-[min(32rem,calc(100vw-2rem))]"} overflow-y-auto rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}
    >
      {open && (
        <>
          <div className="flex items-start justify-between gap-3">
            <h2 id={id} className="text-base font-semibold">{title}</h2>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose} className={`${FOCUS} max-sm:size-11`}><X aria-hidden /></Button>
          </div>
          <div className="mt-3 flex flex-col gap-4">{children}</div>
        </>
      )}
    </dialog>
  );
}

/** Field wrapper: visible label above the control. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}
