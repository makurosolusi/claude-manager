import { useEffect, useState } from "react";
import { MessageSquareShare, Trash2 } from "lucide-react";
import { ATTACHMENTS_API, type AttachmentItem } from "../../attachments/attachments.types.ts";
import { DeleteFlowView, UndoDeleteBar, useImageDelete } from "@/components/chat.attachments.delete.tsx";
import { itemKey, pickedItems, SelectBar, useImageSelection } from "@/components/chat.attachments.select.tsx";
import { imageLabel } from "@/components/chat.images.tsx";
import { Lightbox, LIGHTBOX_BTN, type LightboxImage } from "@/components/chat.lightbox.tsx";
import { useExpandedLayer } from "@/components/dock.expand.tsx";
import { FileRow, GridCell, isViewable } from "@/components/files.cells.tsx";
import { SizeToggle } from "@/components/files.toolbar.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useImagesVersion } from "@/lib/attachments.deleted.ts";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import { gridColumns, useElementWidth, useFilesPrefs, type FilesPrefsApi } from "@/lib/files.view.ts";
import { call, whyOf } from "@/lib/managers.client.ts";

export { senderOf } from "@/components/files.cells.tsx";

/** The chat's stored images, newest first; read again whenever `refresh` changes (a new message or tool result, a delete). */
export function useChatAttachments(managerId: string, refresh: unknown) {
  const [state, setState] = useState<{ items: AttachmentItem[]; next: string | null; error: string | null; loading: boolean }>({ items: [], next: null, error: null, loading: true });
  useEffect(() => {
    let live = true;
    call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}`).then(
      (r) => live && setState({ ...r, error: null, loading: false }),
      (e: unknown) => live && setState((s) => ({ ...s, error: whyOf(e), loading: false })),
    );
    return () => { live = false; };
  }, [managerId, refresh]);
  const more = () => state.next !== null && call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}&before=${encodeURIComponent(state.next)}`).then(
    (r) => setState((s) => ({ ...s, items: [...s.items, ...r.items], next: r.next })),
    (e: unknown) => setState((s) => ({ ...s, error: whyOf(e) })),
  );
  return { ...state, more };
}

/** The Files card's refresh key: the chat's own signal plus the tab's images version. */
export const filesRefresh = (refresh: unknown, imagesVersion: number): string => `${String(refresh)}:${imagesVersion}`;

interface Props {
  managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void;
  /** The view and size (kept by the dock, so the header toggle and every copy of the panel agree). */
  prefs: FilesPrefsApi;
  /** In the modal drawer: Undo shows here, not as the page toast. */
  inDrawer?: boolean;
}

/**
 * The chat's files: every image sent or returned by a tool, as a grid or a list; a click opens the viewer (Show in chat, Delete and Copy
 * in it); Select and Delete (one or a selection, with Undo) for the owner. Expanded, the viewer and the delete confirm live in the expanded layer.
 */
export function ChatAttachments({ managerId, refresh, onLocate, prefs, inDrawer = false }: Props) {
  // Read again after a new message, and after any delete, restore or Undo in this tab (the chat's thumbnails, the toast, this card).
  const changed = useImagesVersion();
  const a = useChatAttachments(managerId, filesRefresh(refresh, changed));
  const canWrite = useWriteMode() === true;
  const layer = useExpandedLayer();
  const sel = useImageSelection();
  const flow = useImageDelete(sel.stop);
  const [open, setOpen] = useState<number | null>(null);
  const [measure, width] = useElementWidth();
  const ask = (items: AttachmentItem[]) => flow.request(items.map(({ uuid, idx }) => ({ uuid, idx })));
  const viewable = a.items.filter(isViewable);
  const shown: LightboxImage[] = viewable.map((it) => ({ key: it.key, mime: it.mime, label: imageLabel(it, it.idx), size: it.size }));
  const show = (it: AttachmentItem) => onLocate && (() => { setOpen(null); layer?.close(); onLocate({ kind: it.kind, uuid: it.uuid }); });
  const rowProps = (it: AttachmentItem) => ({
    it, canWrite, selecting: sel.on, busy: flow.busy, picked: sel.picked.has(itemKey(it)),
    // The grid's hover checkbox starts select mode by itself.
    onToggle: () => { if (!sel.on) sel.start(); sel.toggle(itemKey(it)); },
    onOpen: () => setOpen(viewable.indexOf(it)), onDelete: () => ask([it]), onLocate: show(it),
  });
  const lightboxActions = (_: LightboxImage, i: number) => {
    const it = viewable[i];
    if (!it) return null;
    const locate = show(it);
    return (
      <>
        {locate && <Tooltip content="Show in chat" side="bottom"><button type="button" className={LIGHTBOX_BTN} aria-label="Show in chat" onClick={locate}><MessageSquareShare aria-hidden className="size-4" /></button></Tooltip>}
        {canWrite && <Tooltip content="Delete" side="bottom"><button type="button" className={LIGHTBOX_BTN} aria-label="Delete" onClick={() => { setOpen(null); ask([it]); }}><Trash2 aria-hidden className="size-4" /></button></Tooltip>}
      </>
    );
  };
  const viewer = open !== null && open >= 0 && open < shown.length ? <Lightbox images={shown} start={open} onClose={() => setOpen(null)} actions={lightboxActions} embedded={layer !== null} /> : null;
  const body = a.loading ? <p className="text-xs text-muted-foreground">Loading…</p>
    : a.error ? <p role="alert" className="text-xs text-tone-danger-fg">Could not list the images: {a.error}</p>
    : !a.items.length ? <p className="text-xs text-muted-foreground">No images in this chat yet.</p>
    : (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {prefs.view === "grid" ? <SizeToggle size={prefs.size} onChange={prefs.setSize} /> : <span />}
          {canWrite && <div className="min-w-0 flex-1"><SelectBar on={sel.on} count={sel.picked.size} busy={flow.busy} onStart={sel.start} onAll={() => sel.all(a.items)} onDelete={() => ask(pickedItems(a.items, sel.picked))} onCancel={sel.stop} /></div>}
        </div>
        {prefs.view === "grid"
          ? <ul aria-label="Images in this chat" style={{ gridTemplateColumns: `repeat(${gridColumns(width, prefs.size)}, minmax(0, 1fr))` }} className="grid gap-2">{a.items.map((it) => <GridCell key={itemKey(it)} {...rowProps(it)} />)}</ul>
          : <ul aria-label="Images in this chat" className="flex flex-col gap-2">{a.items.map((it) => <FileRow key={itemKey(it)} {...rowProps(it)} />)}</ul>}
        {a.next !== null && <button type="button" onClick={() => void a.more()} className="h-8 rounded-md border text-xs hover:bg-accent max-sm:h-11">Show older</button>}
      </>
    );
  // Expanded: the viewer takes the place of the list inside the one modal layer (it never opens a second dialog).
  if (layer && viewer) return <>{viewer}</>;
  return (
    <div ref={measure} className="flex flex-col gap-3">
      {canWrite && (inDrawer || layer) && <UndoDeleteBar />}
      {body}
      {viewer}
      {canWrite && <DeleteFlowView flow={flow} inline={layer !== null} />}
    </div>
  );
}
