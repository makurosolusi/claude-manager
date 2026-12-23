import { useEffect } from "react";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { Toast } from "@/lib/workspace.chats.use.ts";
import { words } from "../../lang/lang.ts";

/** How long a toast with an Undo stays. */
export const ACTION_TOAST_MS = 10_000;

const SAY = words({ undo: "Undo", dismiss: "Dismiss" }, { undo: "Batalkan", dismiss: "Tutup" });

/** A short status line with an optional Undo, at the bottom of the chats list; it leaves by itself, or with ✕. */
export function UndoToast({ toast, onUndo, onClose }: { toast: Pick<Toast, "text">; onUndo?: () => void; onClose: () => void }) {
  // Per toast, not per text: a second "Archived 1 chat." gets its own full time.
  useEffect(() => { const t = setTimeout(onClose, ACTION_TOAST_MS); return () => clearTimeout(t); }, [toast, onClose]);
  const t = SAY();
  return (
    <div role="status" className="sticky bottom-0 mt-2 flex items-center gap-2 rounded-md border bg-card px-2 py-1.5 text-xs shadow-xs">
      <span className="min-w-0 flex-1">{toast.text}</span>
      {onUndo && <button type="button" onClick={onUndo} className={`rounded px-1.5 py-0.5 font-medium text-primary hover:bg-accent max-sm:min-h-11 max-sm:min-w-11 ${FOCUS}`}>{t.undo}</button>}
      <button type="button" aria-label={t.dismiss}onClick={onClose} className={`rounded px-1.5 py-0.5 text-muted-foreground hover:bg-accent max-sm:min-h-11 max-sm:min-w-11 ${FOCUS}`}>✕</button>
    </div>
  );
}
