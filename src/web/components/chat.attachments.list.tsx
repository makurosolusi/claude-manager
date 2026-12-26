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
import { gridColumns, useElementWidth,type FilesPrefsApi } from "@/lib/files.view.ts";
import { useHeld } from "@/lib/held.use.ts";
import { restoreFocus } from "@/lib/lightbox.keys.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";

export { senderOf } from "@/components/files.cells.tsx";

interface Page { items: AttachmentItem[]; next: string | null }
type Kind = AttachmentItem["kind"];
/** One chat's reads, run one after another so a refresh and "older" never cross. */
interface Chat extends Page { id: string; kind?: Kind; queue: Promise<unknown>; turn: number; older: boolean }
interface Listed extends Page { of: Chat; error: string | null; loading: boolean; busy?: boolean; moreError?: string | null }

const readPage = (managerId: string, kind: Kind | undefined, before: string | null) =>
  call<Page>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}${kind ? `&kind=${kind}` : ""}${before === null ? "" : `&before=${encodeURIComponent(before)}`}`);
const newChat = (id: string, kind: Kind | undefined, kept: Page | undefined): Chat => ({ id, kind, items: kept?.items ?? [], next: kept?.next ?? null, queue: Promise.resolve(), turn: 0, older: false });
/** Until the first read: the pictures kept from the last one, else loading. */
const unread = (of: Chat): Listed => ({ of, items: of.items, next: of.next, error: null, loading: !of.items.length });

/** The chat's stored images, newest first; read again whenever `refresh` changes (a new message or tool result, a delete). */
export function useChatAttachments(managerId: string, refresh: unknown, kind?: Kind) {
  const { data: kept, restored, hold } = useHeld<Page>(heldName("card:pictures", kind ? `${managerId}:${kind}` : managerId));
  const current = useRef<Chat | null>(null);
  if (current.current?.id !== managerId || current.current.kind !== kind) current.current = newChat(managerId, kind, kept);
  const chat = current.current;
  const [state, setState] = useState<Listed>(() => unread(chat));
  const view = state.of === chat ? state : unread(chat);
  const patch = (p: Partial<Listed>) => { if (current.current === chat) setState((s) => ({ ...(s.of === chat ? s : unread(chat)), ...p })); };
  useEffect(() => {
    const turn = ++chat.turn;
    const live = () => current.current === chat && chat.turn === turn;
    // As many as were loaded, then swapped in at once: he keeps his page, and deleted ones are gone.
    chat.queue = chat.queue.then(async () => {
      const items: AttachmentItem[] = [];
      let next: string | null = null;
      do {
        if (!live()) return;
        const r: Page = await readPage(chat.id, chat.kind, next);
        if (next === null && live()) hold(r);
        items.push(...r.items);
        next = r.next;
      } while (next !== null && items.length < chat.items.length);
      if (!live()) return;
      Object.assign(chat, { items, next });
      patch({ items, next, error: null, moreError: null, loading: false });
    }).catch((e: unknown) => { if (live()) patch({ error: whyOf(e), loading: false }); });
    return () => { chat.turn++; };
  }, [chat, refresh, hold]);
  /** Reads older pages until `want` are loaded (else one page); answers with how many are, also after a failure. */
  const more = (want?: number): Promise<number> | undefined => {
    if (view.next === null || chat.older) return; // older ones are on their way: a second ask adds nothing
    chat.older = true;
    patch({ busy: true, moreError: null });
    const run = chat.queue.then(async () => {
      const goal = want ?? chat.items.length + 1;
      while (current.current === chat && chat.next !== null && chat.items.length < goal) {
        const r = await readPage(chat.id, chat.kind, chat.next);
        chat.items = [...chat.items, ...r.items];
        chat.next = r.next;
        patch({ items: chat.items, next: chat.next });
      }
    }).catch((e: unknown) => patch({ moreError: whyOf(e) })).then(() => {
      chat.older = false;
      patch({ busy: false });
      return chat.items.length;
    });
    chat.queue = run;
    return run;
  };
  return { ...view, more, restored };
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
    locate: "Tampilkan di chat", del: "Hapus", loading: "Memuat…", failed: (why) => `Tidak bisa memuat list gambar: ${why}`,
    empty: "Belum ada gambar di chat ini", emptyLine: "Gambar yang Anda kirim, dan yang dihasilkan tool, muncul di sini.", list: "Gambar di chat ini", older: "Tampilkan yang lebih lama",
  },
);

interface Props {
  managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void;
  /** The view and size (kept by the dock, so the header toggle and every copy of the panel agree). */
  prefs: FilesPrefsApi;
  /** In the modal drawer: Undo shows here, not as the page toast. */
  inDrawer?: boolean;
  /** Only his pictures, or only the ones tools returned. */
  kind?: Kind;
  /** A picture's name in words, instead of its file name. */
  labelOf?: (it: AttachmentItem) => string;
}

const fileLabel = (it: AttachmentItem) => imageLabel(it, it.idx);

/**
 * The chat's files: every image sent or returned by a tool, as a grid or a list; a click opens the viewer (Show in chat, Delete and Copy
 * in it); Select and Delete (one or a selection, with Undo) for the owner. Expanded, the viewer and the delete confirm live in the expanded layer.
 */
export function ChatAttachments({ managerId, refresh, onLocate, prefs, inDrawer = false, kind, labelOf = fileLabel }: Props) {
  // Read again after a new message, and after any delete, restore or Undo in this tab (the chat's thumbnails, the toast, this card).
  const changed = useImagesVersion();
  const a = useChatAttachments(managerId, filesRefresh(refresh, changed), kind);
  const canWrite = useWriteMode() === true;
  const layer = useExpandedLayer();
  // The expanded view shows 20 images, "Show more" and "Show older" add to them.
  const grown = useShowMore(a.items, { initial: SHOW_MORE_PANEL });
  const sel = useImageSelection();
  const flow = useImageDelete(sel.stop);
  // The image the viewer was opened on, by its key (the viewer then follows the image it shows, whatever the list does).
  const [open, setOpen] = useState<string | null>(null);
  const opener = useRef<string | null>(null);
  const [measure, measured] = useElementWidth();
  // The first draw has no width yet: it takes the card's last one, so the grid keeps its columns.
  const { data: lastWidth, hold: holdWidth } = useHeld<number>(layer ? null : "ui:pictures.width");
  useEffect(() => { if (measured > 0) holdWidth(measured); }, [measured, holdWidth]);
  const width = measured || (lastWidth ?? 0);
  // From before a reload: shown, but nothing is deleted by it.
  const busy = flow.busy || a.restored;
  // The card pages: two rows of tiles, at most five pictures.
  const paged = usePager(a.items, prefs.view === "grid" ? Math.min(SHOW_MORE_WIDGET, 2 * gridColumns(width, prefs.size)) : SHOW_MORE_WIDGET);
  const visible = layer ? grown.visible : paged.visible;
  const turn = useReadingPager(paged.pager, a.next !== null, a.more);
  const askFrom = useRef<string | null>(null);
  const ask = (items: AttachmentItem[]) => items[0] && (askFrom.current = itemKey(items[0]), flow.request(items.map(({ uuid, idx }) => ({ uuid, idx })), labelOf(items[0])));
  const viewable = a.items.filter(isViewable);
  const shown: LightboxImage[] = viewable.map((it) => ({ id: itemKey(it), key: it.key, mime: it.mime, label: labelOf(it), size: it.size }));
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
    it, label: labelOf(it), canWrite, selecting: sel.on, busy, picked: sel.picked.has(itemKey(it)),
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
        {canWrite && !a.restored && <Tooltip content={SAY().del} side="bottom"><button type="button" className={LIGHTBOX_BTN} aria-label={SAY().del}onClick={() => { setOpen(null); ask([it]); }}><Trash2 aria-hidden className="size-4" /></button></Tooltip>}
      </>
    );
  };
  const viewer = open !== null && shown.length > 0 ? <Lightbox images={shown} start={Math.max(0, shown.findIndex((s) => s.id === open))} onClose={() => setOpen(null)} actions={lightboxActions} embedded={layer !== null} /> : null;
  const t = SAY();
  const body = a.loading ? <p className="text-xs text-muted-foreground">{t.loading}</p>
    : a.error && !a.items.length ? <p role="alert" className="text-xs text-tone-danger-fg">{t.failed(a.error)}</p>
    : !a.items.length ? <EmptyState size="compact" icon={ImageIcon} title={t.empty} line={t.emptyLine} />
    : (
      <>
        {/* Size and Select need room: only in the large view, in the drawer (it has no large view), and once a picture is ticked. */}
        {(layer || inDrawer || sel.on) && <div className="flex flex-wrap items-center justify-between gap-2">
          {prefs.view === "grid" ? <SizeToggle size={prefs.size} onChange={prefs.setSize} /> : <span />}
          {canWrite && <div className="min-w-0 flex-1"><SelectBar on={sel.on} count={sel.picked.size} busy={busy} onStart={sel.start} onAll={() => sel.all(a.items)} onDelete={() => ask(pickedItems(a.items, sel.picked))} onCancel={sel.stop} /></div>}
        </div>}
        {prefs.view === "grid"
          ? <ul aria-label={t.list} style={{ gridTemplateColumns: `repeat(${gridColumns(width, prefs.size)}, minmax(0, 1fr))` }} className="grid gap-2">{visible.map((it) => <GridCell key={itemKey(it)} {...rowProps(it)} />)}</ul>
          : <ul aria-label={t.list} className="flex flex-col gap-2">{visible.map((it) => <FileRow key={itemKey(it)} {...rowProps(it)} />)}</ul>}
        {!layer && <Pager {...paged.pager} onPage={turn} more={a.next !== null} label={t.list} />}
        {!layer && a.busy && <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>}
        {(a.error ?? a.moreError) && <p role="alert" className="text-xs text-tone-danger-fg">{t.failed((a.error ?? a.moreError)!)}</p>}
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
