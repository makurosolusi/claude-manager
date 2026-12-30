import { Toast as FloatingToast } from "@/components/toaster.tsx";
import type { Toast } from "@/lib/workspace.chats.use.ts";
import { words } from "../../lang/lang.ts";

/** How long a toast with an Undo stays. */
export const ACTION_TOAST_MS = 10_000;

const SAY = words({ undo: "Undo" }, { undo: "Batalkan" });

const keys = new WeakMap<object, number>();
let made = 0;
/** Per toast, not per text: a second "Archived 1 chat." gets its own full time. */
const keyOf = (toast: object): number => keys.get(toast) ?? (keys.set(toast, ++made), made);

/** A short status line with an optional Undo, in the shared toast region; it leaves by itself, or with its ×. */
export function UndoToast({ toast, onUndo, onClose }: { toast: Pick<Toast, "text">; onUndo?: () => void; onClose: () => void }) {
  return (
    <FloatingToast key={keyOf(toast)} tone="success" autoDismissMs={ACTION_TOAST_MS} onClose={onClose} action={onUndo ? { label: SAY().undo, onClick: onUndo } : undefined}>
      {toast.text}
    </FloatingToast>
  );
}
