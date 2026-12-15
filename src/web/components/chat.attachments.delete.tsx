import { useCallback, useState } from "react";
import type { DeleteResult } from "../../attachments/storage.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Toast } from "@/components/toaster.tsx";
import { markDeleted, markRestored } from "@/lib/attachments.deleted.ts";
import { plural } from "@/lib/format.ts";
import { machineError } from "@/lib/machine.ts";
import { deleteConfirmText, deleteImages, deletedUntil, restoreImages, type ImageId } from "@/lib/storage.client.ts";

// Delete from the Files card: a dry run for the confirm text, the delete, then a toast with Undo.

interface Ask { items: ImageId[]; check: DeleteResult }

/** The delete flow; `onChanged` runs after a delete or an Undo, so the list reads again. */
export function useImageDelete(onChanged: () => void) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; batch: string } | null>(null);
  // Stable: the toast restarts its timer when onClose changes.
  const closeToast = useCallback(() => setDone(null), []);
  const step = async (what: string, fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(`Could not ${what}: ${machineError(e)}`); } finally { setBusy(false); }
  };
  return {
    ask, busy, error, done,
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
        setDone({ text: `Deleted ${plural(r.deleted, "image")}.`, batch: r.batch });
      }
      onChanged();
    }),
    cancel: () => setAsk(null),
    undo: () => void step("undo the delete", async () => {
      const d = done;
      if (!d) return;
      await restoreImages(d.batch);
      markRestored(d.batch);
      setDone(null);
      onChanged();
    }),
    closeToast,
    clearError: () => setError(null),
  };
}

export type ImageDelete = ReturnType<typeof useImageDelete>;

/** The confirm, the Undo toast and the failure line of the delete flow. */
export function DeleteFlowView({ flow }: { flow: ImageDelete }) {
  const n = flow.ask?.items.length ?? 0;
  return (
    <>
      {flow.error && <p role="alert" className="text-xs text-tone-danger-fg">{flow.error}</p>}
      <ConfirmDialog open={flow.ask !== null} title={`Delete ${plural(n, "image")}?`} body={flow.ask ? deleteConfirmText(flow.ask.check) : ""} confirmLabel="Delete" destructive busy={flow.busy} onConfirm={flow.confirm} onCancel={flow.cancel} />
      {flow.done && (
        <Toast tone="success" wide onClose={flow.closeToast}>
          <span className="flex flex-wrap items-center gap-2">
            {flow.done.text}
            <button type="button" disabled={flow.busy} onClick={flow.undo} className="font-medium underline disabled:opacity-60">Undo</button>
          </span>
        </Toast>
      )}
    </>
  );
}
