import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { DeleteResult } from "../../attachments/storage.types.ts";
import { words } from "../../lang/lang.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { claimEscape } from "@/lib/lightbox.keys.ts";
import { Toast } from "@/components/toaster.tsx";
import { markDeleted, markRestored, onBatchRestored } from "@/lib/attachments.deleted.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { machineError } from "@/lib/machine.ts";
import { deleteConfirmText, deleteImages, deletedUntil, restoreImages, type ImageId } from "@/lib/storage.client.ts";

// Delete from the Files card: a dry run for the confirm text, the delete, then an Undo offer. The offer lives in a store: the
// Files card shows it inline while it sits in the open drawer, and UndoDeleteToast (on the chat page) shows it otherwise, so
// closing the drawer moves it to the toast instead of losing it.

interface Ask { items: ImageId[]; check: DeleteResult; target: string }

/** The open confirm: a new request (`clear`) always drops the one before, whatever its own check answers. */
export const askReducer = (_: Ask | null, a: { type: "clear" } | { type: "set"; ask: Ask }): Ask | null => (a.type === "set" ? a.ask : null);

const SAY = words(
  {
    title: (n: number, target: string) => (n === 1 ? `Delete "${target}"?` : `Delete ${plural(n, "image")}, starting with "${target}"?`),
    failed: (step: "check" | "delete", why: string) => `Could not ${step === "check" ? "check the delete" : "delete"}: ${why}`,
    gone: "Nothing to delete: these images are already gone.", deleted: (n: number) => `Deleted ${plural(n, "image")}.`,
    cancel: "Cancel", working: "Working…", del: "Delete", undoFailed: (why: string) => `Could not undo: ${why}`, undo: "Undo", dismiss: "Dismiss",
  },
  {
    title: (n, target) => (n === 1 ? `Hapus "${target}"?` : `Hapus ${fmtInt(n)} gambar, mulai dari "${target}"?`),
    failed: (step, why) => `Tidak bisa ${step === "check" ? "memeriksa penghapusan" : "menghapus"}: ${why}`,
    gone: "Tidak ada yang bisa dihapus: gambar ini sudah tidak ada.", deleted: (n) => `${fmtInt(n)} gambar dihapus.`,
    cancel: "Tidak jadi", working: "Sedang diproses…", del: "Hapus", undoFailed: (why) => `Tidak bisa membatalkan: ${why}`, undo: "Batalkan", dismiss: "Tutup",
  },
);
/** The confirm's title: names what goes ("report.png", or the first of several). */
export const deleteTitle = (n: number, target: string): string => SAY().title(n, target);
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
  const [ask, dispatch] = useReducer(askReducer, null);
  const setAsk = (next: Ask | null) => dispatch(next ? { type: "set", ask: next } : { type: "clear" });
  // Only the newest request may open the confirm: an older check that answers late is dropped.
  const latest = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const step = async (what: "check" | "delete", fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(SAY().failed(what, machineError(e))); } finally { setBusy(false); }
  };
  return {
    ask, busy, error,
    /** Asks the server what deleting `items` would do, then opens the confirm. */
    // `target` is the name of the first image, which the confirm shows. A new request first drops any earlier ask: one that ends
    // in "nothing to delete" or a failed check must never leave the previous confirm armed.
    request: (items: ImageId[], target: string) => { dispatch({ type: "clear" }); const mine = ++latest.current; void step("check", async () => {
      const check = await deleteImages(items, true);
      if (mine !== latest.current) return;
      if (check.deleted === 0) setError(SAY().gone);
      else setAsk({ items, check, target });
    }); },
    confirm: () => void step("delete", async () => {
      const a = ask;
      if (!a) return;
      const r = await deleteImages(a.items);
      setAsk(null);
      if (r.batch) {
        markDeleted(a.items, r.batch, deletedUntil(Date.now()));
        setUndoOffer({ text: SAY().deleted(r.deleted), batch: r.batch });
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
  const title = deleteTitle(n, flow.ask?.target ?? "");
  const body = flow.ask ? deleteConfirmText(flow.ask.check) : "";
  return (
    <>
      {flow.error && <p role="alert" className="text-xs text-tone-danger-fg">{flow.error}</p>}
      {inline && flow.ask && (
        // Esc cancels this card first; the layer around it closes on the next Esc.
        <div role="group" aria-label={title} onKeyDown={(e) => { claimEscape(e, () => { if (!flow.busy) flow.cancel(); }); }} className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] p-3 text-sm">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground">{body}</p>
          <div className="flex justify-end gap-2">
            {/* Starts on Cancel so a stray Enter never confirms. */}
            <Button type="button" variant="outline" autoFocus disabled={flow.busy} onClick={flow.cancel}>{SAY().cancel}</Button>
            <Button type="button" variant="outline" busy={flow.busy && "tool"} disabled={flow.busy} onClick={flow.confirm} className="border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70">{flow.busy ? SAY().working : SAY().del}</Button>
          </div>
        </div>
      )}
      <ConfirmDialog open={!inline && flow.ask !== null} title={title} body={body} confirmLabel={SAY().del} destructive busy={flow.busy} onConfirm={flow.confirm} onCancel={flow.cancel} />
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
      (e: unknown) => setError(SAY().undoFailed(machineError(e))),
    ).finally(() => setBusy(false));
  };
  return { offer: s.offer, hosts: s.hosts, busy, error, close, undo };
}

const UndoLine = ({ u, offer }: { u: ReturnType<typeof useUndoOffer>; offer: UndoOffer }) => (
  <span className="flex flex-wrap items-center gap-2">
    {u.error ?? offer.text}
    <button type="button" disabled={u.busy} onClick={() => u.undo(offer)} className="font-medium underline disabled:opacity-60">{SAY().undo}</button>
  </span>
);

/** The offer inline at the top of the Files card while the card is in the open drawer; the page toast steps aside meanwhile. */
export function UndoDeleteBar() {
  const u = useUndoOffer();
  useEffect(addUndoHost, []);
  if (!u.offer) return null;
  return (
    <div role="status" className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-xs ${u.error ? "bg-tone-danger-bg text-tone-danger-fg" : "bg-foreground/[0.04]"}`}>
      <span className="min-w-0 flex-1"><UndoLine u={u} offer={u.offer} /></span>
      <button type="button" aria-label={SAY().dismiss}onClick={u.close} className="rounded px-1.5 text-muted-foreground hover:bg-accent">✕</button>
    </div>
  );
}

/** The Undo toast of the last delete; mount it where it outlives the Files card (the chat page). Hidden while the bar shows it. */
export function UndoDeleteToast() {
  const u = useUndoOffer();
  if (!u.offer || u.hosts > 0) return null;
  const offer = u.offer;
  // Not the toast's `action`: the toast stays until the restore answers, and tells a failure.
  return (
    <Toast tone={u.error ? "danger" : "success"} onClose={u.close}>
      {u.error ?? offer.text}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="xs" variant="outline" disabled={u.busy} onClick={() => u.undo(offer)}>{SAY().undo}</Button>
      </div>
    </Toast>
  );
}
