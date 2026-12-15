import { useCallback, useState, useSyncExternalStore } from "react";
import type { DeleteResult } from "../../attachments/storage.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Toast } from "@/components/toaster.tsx";
import { markDeleted, markRestored } from "@/lib/attachments.deleted.ts";
import { plural } from "@/lib/format.ts";
import { machineError } from "@/lib/machine.ts";
import { deleteConfirmText, deleteImages, deletedUntil, restoreImages, type ImageId } from "@/lib/storage.client.ts";

// Delete from the Files card: a dry run for the confirm text, the delete, then a toast with Undo. The toast lives in a store
// and is shown by UndoDeleteToast outside the dock: the Files card may sit in a drawer, and closing it must not lose Undo.

interface Ask { items: ImageId[]; check: DeleteResult }
/** The last delete Undo can take back. */
export interface UndoOffer { text: string; batch: string }

let offer: UndoOffer | null = null;
const listeners = new Set<() => void>();
/** Offers Undo for a delete (null takes the offer away). */
export function setUndoOffer(next: UndoOffer | null): void {
  offer = next;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const current = () => offer;

/** The delete flow of one Files card; `onDeleted` runs after a delete. */
export function useImageDelete(onDeleted: () => void) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const step = async (what: string, fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(`Could not ${what}: ${machineError(e)}`); } finally { setBusy(false); }
  };
  return {
    ask, busy, error,
    /** Asks the server what deleting `items` would do, then opens the confirm. */
    request: (items: ImageId[]) => void step("check the delete", async () => {
      const check = await deleteImages(items, true);
      if (check.deleted === 0) setError("Nothing to delete: these images are already gone.");
      else setAsk({ items, check });
    }),
    confirm: () => void step("delete", async () => {
      const a = ask;
      if (!a) return;
      const r = await deleteImages(a.items);
      setAsk(null);
      if (r.batch) {
        markDeleted(a.items, r.batch, deletedUntil(Date.now()));
        setUndoOffer({ text: `Deleted ${plural(r.deleted, "image")}.`, batch: r.batch });
      }
      onDeleted();
    }),
    cancel: () => setAsk(null),
    clearError: () => setError(null),
  };
}

export type ImageDelete = ReturnType<typeof useImageDelete>;

/** The confirm and the failure line of the delete flow. */
export function DeleteFlowView({ flow }: { flow: ImageDelete }) {
  const n = flow.ask?.items.length ?? 0;
  return (
    <>
      {flow.error && <p role="alert" className="text-xs text-tone-danger-fg">{flow.error}</p>}
      <ConfirmDialog open={flow.ask !== null} title={`Delete ${plural(n, "image")}?`} body={flow.ask ? deleteConfirmText(flow.ask.check) : ""} confirmLabel="Delete" destructive busy={flow.busy} onConfirm={flow.confirm} onCancel={flow.cancel} />
    </>
  );
}

/** The Undo toast of the last delete; mount it where it outlives the Files card (the chat page). */
export function UndoDeleteToast() {
  const shown = useSyncExternalStore(subscribe, current, current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stable: the toast restarts its timer when onClose changes.
  const close = useCallback(() => { setError(null); setUndoOffer(null); }, []);
  if (!shown) return null;
  const undo = () => {
    setBusy(true);
    setError(null);
    restoreImages(shown.batch).then(
      () => { markRestored(shown.batch); setUndoOffer(null); },
      (e: unknown) => setError(`Could not undo: ${machineError(e)}`),
    ).finally(() => setBusy(false));
  };
  return (
    <Toast tone={error ? "danger" : "success"} wide onClose={close}>
      <span className="flex flex-wrap items-center gap-2">
        {error ?? shown.text}
        <button type="button" disabled={busy} onClick={undo} className="font-medium underline disabled:opacity-60">Undo</button>
      </span>
    </Toast>
  );
}
