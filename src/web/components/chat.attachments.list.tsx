import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon, MessageSquareShare, Trash2 } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { Pager, usePager, useReadingPager } from "@/components/pager.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { words } from "../../lang/lang.ts";
import { ATTACHMENTS_API,type AttachmentItem } from "../../attachments/attachments.types.ts";
import { DeleteFlowView, UndoDeleteBar, useImageDelete, type ImageDelete } from "@/components/chat.attachments.delete.tsx";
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
import { restoreFocus } from "@/lib/lightbox.keys.ts";
import { call, whyOf } from "@/lib/managers.client.ts";

export { senderOf } from "@/components/files.cells.tsx";

/** The chat's stored images, newest first; read again whenever `refresh` changes (a new message or tool result, a delete). */
export function useChatAttachments(managerId: string, refresh: unknown) {
  const [state, setState] = useState<{ items: AttachmentItem[]; next: string | null; error: string | null; loading: boolean; busy?: boolean; moreError?: string | null }>({ items: [], next: null, error: null, loading: true });
  const reading = useRef(false); // older ones are on their way: a second ask adds nothing
  useEffect(() => {
    let live = true;
    call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}`).then(
      (r) => live && setState({ ...r, error: null, loading: false }),
      (e: unknown) => live && setState((s) => ({ ...s, error: whyOf(e), loading: false })),
    );
    return () => { live = false; };
  }, [managerId, refresh]);
  /** Reads older pages until `want` are loaded (else one page); answers with how many are, also after a failure. */
  const more = (want = state.items.length + 1): Promise<number> | undefined => {
    if (state.next === null || reading.current) return;
    reading.current = true;
    setState((s) => ({ ...s, busy: true, moreError: null }));
    let count = state.items.length;
    const read = async (before: string | null) => {
      while (before !== null && count < want) {
        const r = await call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}&before=${encodeURIComponent(before)}`);
        before = r.next;
        count += r.items.length;
        setState((s) => ({ ...s, items: [...s.items, ...r.items], next: r.next }));
      }
    };
    return read(state.next).then(
      () => setState((s) => ({ ...s, busy: false })),
      (e: unknown) => setState((s) => ({ ...s, moreError: whyOf(e), busy: false })),
    ).then(() => count).finally(() => { reading.current = false; });
  };
  return { ...state, more };
}

/** The Files card's refresh key: the chat's own signal plus the tab's images version. */
export const filesRefresh = (refresh: unknown, imagesVersion: number): string => `${String(refresh)}:${imagesVersion}`;

/** The viewer's image to keep open: none once there is nothing to show, so it never comes back on its own when images do. */
export const keepOpen = (open: string | null, shownIds: readonly string[]): string | null => (shownIds.length > 0 ? open : null);

/** In the expanded panel while a delete asks: the confirm alone, with the last delete's Undo still above it (it must not expire unseen). */
export const ConfirmLayer = ({ flow }: { flow: ImageDelete }) => (
  <div className="flex flex-col gap-3"><UndoDeleteBar /><DeleteFlowView flow={flow} inline /></div>
);

const SAY = words(
  {
    locate: "Show in chat", del: "Delete", loading: "Loading…", failed: (why: string) => `Could not list the images: ${why}`,
    empty: "No images in this chat yet", emptyLine: "Pictures you send, and ones a tool returns, show here.", list: "Images in this chat", older: "Show older",
  },
  {
    locate: "Tampilkan di chat", del: "Hapus", loading: "Memuat…", failed: (why) => `Tidak bisa memuat daftar gambar: ${why}`,
    empty: "Belum ada gambar di chat ini", emptyLine: "Gambar yang Anda kirim, dan yang dihasilkan tool, muncul di sini.", list: "Gambar di chat ini", older: "Tampilkan yang lebih lama",
  },
);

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
  // The expanded view shows 20 images, "Show more" and "Show older" add to them.
  const grown = useShowMore(a.items, { initial: SHOW_MORE_PANEL });
  const sel = useImageSelection();
  const flow = useImageDelete(sel.stop);
  // The image the viewer was opened on, by its key (the viewer then follows the image it shows, whatever the list does).
  const [open, setOpen] = useState<string | null>(null);
  const opener = useRef<string | null>(null);
  const [measure, width] = useElementWidth();
  // The card pages: two rows of tiles, at most five pictures.
  const paged = usePager(a.items, prefs.view === "grid" ? Math.min(SHOW_MORE_WIDGET, 2 * gridColumns(width, prefs.size)) : SHOW_MORE_WIDGET);
  const visible = layer ? grown.visible : paged.visible;
  const turn = useReadingPager(paged.pager, a.next !== null, a.more);
  const askFrom = useRef<string | null>(null);
  const ask = (items: AttachmentItem[]) => items[0] && (askFrom.current = itemKey(items[0]), flow.request(items.map(({ uuid, idx }) => ({ uuid, idx })), imageLabel(items[0], items[0].idx)));
  const viewable = a.items.filter(isViewable);
  const shown: LightboxImage[] = viewable.map((it) => ({ id: itemKey(it), key: it.key, mime: it.mime, label: imageLabel(it, it.idx), size: it.size }));
  // The viewer closed inside the layer: focus goes back to the thumbnail that opened it (or the layer), so Esc and Tab keep working there.
  useEffect(() => {
    if (open !== null || opener.current === null) return;
    const key = opener.current;
    opener.current = null;
    restoreFocus(key, document);
  }, [open]);
  useEffect(() => { if (keepOpen(open, shown.map((s) => s.id!)) !== open) setOpen(null); });
  // The inline confirm closed (Cancel or Delete): its buttons are gone, so focus goes back to the thumbnail or the layer.
  useEffect(() => {
    if (flow.ask !== null || askFrom.current === null) return;
    const key = askFrom.current;
    askFrom.current = null;
    restoreFocus(key, document);
  }, [flow.ask]);
  const show = (it: AttachmentItem) => onLocate && (() => { setOpen(null); layer?.close(); onLocate({ kind: it.kind, uuid: it.uuid }); });
  const rowProps = (it: AttachmentItem) => ({
    it, canWrite, selecting: sel.on, busy: flow.busy, picked: sel.picked.has(itemKey(it)),
    // The grid's hover checkbox starts select mode by itself.
    onToggle: () => { if (!sel.on) sel.start(); sel.toggle(itemKey(it)); },
    onOpen: () => { opener.current = itemKey(it); setOpen(itemKey(it)); }, onDelete: () => ask([it]), onLocate: show(it),
  });
  const lightboxActions = (_: LightboxImage, i: number) => {
    const it = viewable[i];
    if (!it) return null;
    const locate = show(it);
    return (
      <>
        {locate && <Tooltip content={SAY().locate} side="bottom"><button type="button" className={LIGHTBOX_BTN} aria-label={SAY().locate} onClick={locate}><MessageSquareShare aria-hidden className="size-4" /></button></Tooltip>}
        {canWrite && <Tooltip content={SAY().del} side="bottom"><button type="button" className={LIGHTBOX_BTN} aria-label={SAY().del}onClick={() => { setOpen(null); ask([it]); }}><Trash2 aria-hidden className="size-4" /></button></Tooltip>}
      </>
    );
  };
  const viewer = open !== null && shown.length > 0 ? <Lightbox images={shown} start={Math.max(0, shown.findIndex((s) => s.id === open))} onClose={() => setOpen(null)} actions={lightboxActions} embedded={layer !== null} /> : null;
  const t = SAY();
  const body = a.loading ? <p className="text-xs text-muted-foreground">{t.loading}</p>
    : a.error ? <p role="alert" className="text-xs text-tone-danger-fg">{t.failed(a.error)}</p>
    : !a.items.length ? <EmptyState size="compact" icon={ImageIcon} title={t.empty} line={t.emptyLine} />
    : (
      <>
        {/* Size and Select need room: only in the large view, in the drawer (it has no large view), and once a picture is ticked. */}
        {(layer || inDrawer || sel.on) && <div className="flex flex-wrap items-center justify-between gap-2">
          {prefs.view === "grid" ? <SizeToggle size={prefs.size} onChange={prefs.setSize} /> : <span />}
          {canWrite && <div className="min-w-0 flex-1"><SelectBar on={sel.on} count={sel.picked.size} busy={flow.busy} onStart={sel.start} onAll={() => sel.all(a.items)} onDelete={() => ask(pickedItems(a.items, sel.picked))} onCancel={sel.stop} /></div>}
        </div>}
        {prefs.view === "grid"
          ? <ul aria-label={t.list} style={{ gridTemplateColumns: `repeat(${gridColumns(width, prefs.size)}, minmax(0, 1fr))` }} className="grid gap-2">{visible.map((it) => <GridCell key={itemKey(it)} {...rowProps(it)} />)}</ul>
          : <ul aria-label={t.list} className="flex flex-col gap-2">{visible.map((it) => <FileRow key={itemKey(it)} {...rowProps(it)} />)}</ul>}
        {!layer && <Pager {...paged.pager} onPage={turn} more={a.next !== null} label={t.list} />}
        {!layer && a.busy && <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>}
        {a.moreError && <p role="alert" className="text-xs text-tone-danger-fg">{t.failed(a.moreError)}</p>}
        {layer && <ShowMore left={grown.left} onMore={grown.more} />}
        {layer && a.next !== null && <button type="button" onClick={() => void a.more()} className="h-8 rounded-md border text-xs hover:bg-accent max-sm:h-11">{t.older}</button>}
      </>
    );
  // Expanded: the confirm takes the place of the list (nothing else can be picked or deleted while it asks), and the viewer too:
  // the one modal layer never holds a second dialog.
  if (layer && canWrite && flow.ask) return <ConfirmLayer flow={flow} />;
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
