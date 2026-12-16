import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { DeleteResult } from "../../attachments/storage.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Toast } from "@/components/toaster.tsx";
import { markDeleted, markRestored, onBatchRestored } from "@/lib/attachments.deleted.ts";
import { plural } from "@/lib/format.ts";
import { machineError } from "@/lib/machine.ts";
import { deleteConfirmText, deleteImages, deletedUntil, restoreImages, type ImageId } from "@/lib/storage.client.ts";

// Delete from the Files card: a dry run for the confirm text, the delete, then an Undo offer. The offer lives in a store: the
// Files card shows it inline while it sits in the open drawer, and UndoDeleteToast (on the chat page) shows it otherwise, so
// closing the drawer moves it to the toast instead of losing it.

interface Ask { items: ImageId[]; check: DeleteResult }
/** The last delete Undo can take back. */
export interface UndoOffer { text: string; batch: string }

// One offer, shown once: inline in the Files card while that card is in the open drawer (a modal dialog blocks clicks on the
// page toast), as the page toast otherwise. `hosts` counts the mounted inline places.
let state: { offer: UndoOffer | null; hosts: number } = { offer: null, hosts: 0 };
const listeners = new Set<() => void>();
const update = (next: Partial<typeof state>) => {
  state = { ...state, ...next };
  for (const l of listeners) l();
};
/** Offers Undo for a delete (null takes the offer away). */
export const setUndoOffer = (next: UndoOffer | null): void => update({ offer: next });
/** Registers an inline place for the offer (the Files card in the drawer) while it is mounted; returns the unregister. */
export function addUndoHost(): () => void {
  update({ hosts: state.hosts + 1 });
  return () => update({ hosts: state.hosts - 1 });
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const current = () => state;
// A restore of the offer's batch by any path (a thumbnail's Restore, Undo) makes the offer stale: take it away.
onBatchRestored((batch) => { if (state.offer?.batch === batch) setUndoOffer(null); });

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

/**
 * The confirm and the failure line of the delete flow. `inline` (inside an expanded panel, which is a modal layer already)
 * asks in a card in that layer instead of a second dialog on top of it.
 */
export function DeleteFlowView({ flow, inline = false }: { flow: ImageDelete; inline?: boolean }) {
  const n = flow.ask?.items.length ?? 0;
  const title = `Delete ${plural(n, "image")}?`;
  const body = flow.ask ? deleteConfirmText(flow.ask.check) : "";
  return (
    <>
      {flow.error && <p role="alert" className="text-xs text-tone-danger-fg">{flow.error}</p>}
      {inline && flow.ask && (
        <div role="group" aria-label={title} className="flex flex-col gap-2 rounded-md border border-tone-danger-border bg-card p-3 text-sm">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground">{body}</p>
          <div className="flex justify-end gap-2">
            {/* Starts on Cancel so a stray Enter never confirms. */}
            <Button type="button" variant="outline" autoFocus disabled={flow.busy} onClick={flow.cancel}>Cancel</Button>
            <Button type="button" variant="outline" disabled={flow.busy} onClick={flow.confirm} className="border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70">{flow.busy ? "Working…" : "Delete"}</Button>
          </div>
        </div>
      )}
      <ConfirmDialog open={!inline && flow.ask !== null} title={title} body={body} confirmLabel="Delete" destructive busy={flow.busy} onConfirm={flow.confirm} onCancel={flow.cancel} />
    </>
  );
}

/** The offer, its Undo and Dismiss, shared by the inline bar and the toast. */
function useUndoOffer() {
  const s = useSyncExternalStore(subscribe, current, current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stable: the toast restarts its timer when onClose changes.
  const close = useCallback(() => { setError(null); setUndoOffer(null); }, []);
  const undo = (offer: UndoOffer) => {
    setBusy(true);
    setError(null);
    restoreImages(offer.batch).then(
      () => { markRestored(offer.batch); setUndoOffer(null); },
      (e: unknown) => setError(`Could not undo: ${machineError(e)}`),
    ).finally(() => setBusy(false));
  };
  return { offer: s.offer, hosts: s.hosts, busy, error, close, undo };
}

const UndoLine = ({ u, offer }: { u: ReturnType<typeof useUndoOffer>; offer: UndoOffer }) => (
  <span className="flex flex-wrap items-center gap-2">
    {u.error ?? offer.text}
    <button type="button" disabled={u.busy} onClick={() => u.undo(offer)} className="font-medium underline disabled:opacity-60">Undo</button>
  </span>
);

/** The offer inline at the top of the Files card while the card is in the open drawer; the page toast steps aside meanwhile. */
export function UndoDeleteBar() {
  const u = useUndoOffer();
  useEffect(addUndoHost, []);
  if (!u.offer) return null;
  return (
    <div role="status" className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-xs ${u.error ? "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg" : "bg-card"}`}>
      <span className="min-w-0 flex-1"><UndoLine u={u} offer={u.offer} /></span>
      <button type="button" aria-label="Dismiss" onClick={u.close} className="rounded px-1.5 text-muted-foreground hover:bg-accent">✕</button>
    </div>
  );
}

/** The Undo toast of the last delete; mount it where it outlives the Files card (the chat page). Hidden while the bar shows it. */
export function UndoDeleteToast() {
  const u = useUndoOffer();
  if (!u.offer || u.hosts > 0) return null;
  return <Toast tone={u.error ? "danger" : "success"} wide onClose={u.close}><UndoLine u={u} offer={u.offer} /></Toast>;
}
