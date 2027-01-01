import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, File as FileIcon, Image as ImageIcon, Pencil, Undo2, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Lightbox, LIGHTBOX_BTN } from "@/components/chat.lightbox.tsx";
import { ScreenshotEditor } from "@/components/screenshot.editor.lazy.tsx";
import { isGenericName } from "../../attachments/picture.marks.ts";
import type { Source } from "@/lib/screenshot.render.ts";
import type { Attachment } from "@/lib/workspace.attach.ts";
import { PasteChip, type CardActions } from "@/components/workspace.paste.card.tsx";
import type { PastedCard } from "@/lib/pasted.cards.use.ts";
import { words } from "../../lang/lang.ts";

/** What names a chip: its file name, or null when an image has a generic paste name (the chip then shows no name). */
export const chipName = (a: Pick<Attachment, "name" | "image">): string | null => (a.image && isGenericName(a.name) ? null : a.name);

/** A chip's own buttons: a 44 px target on phones. */
const SMALL = "inline-flex size-7 items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11";
const SAY = words(
  {
    noDraw: "This picture could not be opened.", image: (n: number) => `image ${n}`, open: (label: string) => `Open ${label}`,
    noPreview: "Preview not available", noPreviewOf: (n: number) => `Image ${n} (preview not available)`, uploading: (label: string) => `Uploading ${label}`,
    waiting: "Connection lost. Trying again…", insert: (n: number) => `Insert image ${n} in the text`, drawOn: (label: string) => `Draw on ${label}`, drawIt: "Draw on it",
    undoOn: (label: string) => `Undo drawing on ${label}`, undo: "Undo drawing", remove: (label: string) => `Remove ${label}`, use: "Use this picture", list: "Attachments",
  },
  {
    noDraw: "Gambar ini tidak bisa dibuka.", image: (n) => `gambar ${n}`, open: (label) => `Buka ${label}`,
    noPreview: "Preview tidak ada", noPreviewOf: (n) => `Gambar ${n} (preview tidak ada)`, uploading: (label) => `Meng-upload ${label}`,
    waiting: "Koneksi putus. Dicoba lagi…", insert: (n) => `Sisipkan gambar ${n} ke teks`, drawOn: (label) => `Coret-coret ${label}`, drawIt: "Coret-coret gambar",
    undoOn: (label) => `Batalkan coretan di ${label}`, undo: "Batalkan coretan", remove: (label) => `Hapus ${label}`, use: "Pakai gambar ini", list: "Lampiran",
  },
);

interface ChipActions {
  onRemove: (key: string) => void; /** Puts the mark of picture `n` in the text. */ onInsert: (n: number) => void;
  /** The drawn copy of a picture, which takes its place. */ onDraw: (key: string, png: Blob) => void;
  /** Puts the picture as it was back. */ onUndoDraw: (key: string) => void;
}

/** One attachment: preview (opens full size), name, upload progress or error, Remove, and for a picture its number, which puts its mark in the text, and Draw. `n` is its place among the images. */
function Chip({ a, n, onRemove, onInsert, onDraw, onUndoDraw }: { a: Attachment; n: number } & ChipActions) {
  const [open, setOpen] = useState(false);
  const [canvas, setCanvas] = useState<Source | null>(null);
  const [noDraw, setNoDraw] = useState(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const shown = chipName(a);
  const t = SAY();
  const label = shown ?? t.image(n);
  const Icon = a.status === "error" ? CircleAlert : a.image ? ImageIcon : FileIcon;
  const preview = a.preview && a.status !== "error" ? a.preview : null;
  const noPreview = a.image && a.status === "done" && !preview; // restored without its picture: say so rather than show a bare icon
  const drawable = a.image && a.status === "done" && !!a.file;
  const draw = () => {
    setOpen(false);
    setNoDraw(false);
    createImageBitmap(a.file!).then(setCanvas, () => setNoDraw(true));
  };
  const close = () => { setCanvas(null); requestAnimationFrame(() => pencil.current?.focus()); };
  const undo = () => { setOpen(false); onUndoDraw(a.key); requestAnimationFrame(() => pencil.current?.focus()); };
  return (
    <li className="flex shrink-0 items-center gap-1 rounded-lg bg-foreground/[0.06] p-0.5 text-xs" data-status={a.status}>
      {preview
        ? <button type="button" aria-label={t.open(label)} onClick={() => setOpen(true)} className="size-8 shrink-0 overflow-hidden rounded-md outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11"><img src={preview} alt="" draggable={false} className="size-full object-cover" /></button>
        : a.status === "uploading" ? <ActMark act="send" size={16} className="ml-1" />
        : <Icon aria-hidden className={a.status === "error" ? "ml-1 size-4 shrink-0 text-destructive" : "ml-1 size-4 shrink-0 text-muted-foreground"} />}
      {(shown || noPreview || noDraw || a.status === "uploading" || a.status === "error") && (
        <span className="flex min-w-0 flex-col">
          {shown && <span title={shown} className={`${a.image ? "max-w-24" : "max-w-40"} truncate font-medium`}>{shown}</span>}
          {noPreview && <span className="max-w-40 truncate text-muted-foreground">{shown ? t.noPreview : t.noPreviewOf(n)}</span>}
          {noDraw && <span role="alert" className="max-w-40 truncate text-destructive" title={t.noDraw}>{t.noDraw}</span>}
          {a.status === "uploading" && <span role="progressbar" aria-label={t.uploading(label)}aria-valuemin={0} aria-valuemax={100} aria-valuenow={a.progress} className="mt-0.5 h-1 w-24 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${a.progress}%` }} /></span>}
          {a.status === "uploading" && a.waiting && <span role="status" className="whitespace-nowrap text-muted-foreground">{t.waiting}</span>}
          {a.status === "error" && <span role="alert" className="max-w-40 truncate text-destructive">{a.error}</span>}
        </span>
      )}
      <span className="flex items-center">
        {/* Pressing the number must not take the cursor out of the text: that is where the mark goes. */}
        {n > 0 && (
          <button type="button" aria-label={t.insert(n)} title={t.insert(n)} disabled={a.status === "error"} onMouseDown={(e) => e.preventDefault()} onClick={() => onInsert(n)} className={`${SMALL} disabled:pointer-events-none disabled:opacity-60`}>
            <span aria-hidden className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm bg-secondary px-1 font-semibold text-secondary-foreground tabular-nums">{n}</span>
          </button>
        )}
        {drawable && <button ref={pencil} type="button" aria-label={t.drawOn(label)} title={t.drawIt} onClick={draw} className={SMALL}><Pencil aria-hidden className="size-3.5" /></button>}
        {a.original && <button type="button" aria-label={t.undoOn(label)} title={t.undo} onClick={undo} className={SMALL}><Undo2 aria-hidden className="size-3.5" /></button>}
        <button type="button" aria-label={t.remove(label)}onClick={() => onRemove(a.key)} className={SMALL}>
          <X aria-hidden className="size-3.5" />
        </button>
      </span>
      {open && preview && (
        <Lightbox images={[{ key: a.key, mime: "image/*", label, src: preview }]} start={0} onClose={() => setOpen(false)} edit={false}
          actions={() => <>
            {drawable && <button type="button" aria-label={t.drawIt} title={t.drawIt} onClick={draw} className={LIGHTBOX_BTN}><Pencil aria-hidden className="size-4" /></button>}
            {a.original && <button type="button" aria-label={t.undo} title={t.undo} onClick={undo}className={LIGHTBOX_BTN}><Undo2 aria-hidden className="size-4" /></button>}
          </>} />
      )}
      {canvas && createPortal(
        <ScreenshotEditor source={canvas} name={a.name} draw={{ tool: "circle", sendLabel: t.use, label: t.drawOn(label) }} onCancel={close} onSend={(png) => { onDraw(a.key, png); close(); }} />,
        document.body,
      )}
    </li>
  );
}

const none = () => {};

/** What is on the message being written, long pastes before files: one low row that scrolls sideways and shows what was added last. */
export function AttachmentChips({ items, cards = [], onEditCard = none, onPutCard = none, onRemoveCard = none, ...act }: { items: readonly Attachment[]; cards?: readonly PastedCard[] } & ChipActions & Partial<CardActions>) {
  const row = useRef<HTMLUListElement>(null);
  const count = useRef(0);
  const total = items.length + cards.length;
  useEffect(() => {
    if (total > count.current) row.current?.scrollTo({ left: row.current.scrollWidth });
    count.current = total;
  }, [total]);
  if (total === 0) return null;
  let images = 0;
  return (
    <ul ref={row} aria-label={SAY().list} className="flex gap-1.5 overflow-x-auto overscroll-x-contain px-3 pt-3 pb-1">
      {cards.map((c) => <PasteChip key={c.key} card={c} onEditCard={onEditCard} onPutCard={onPutCard} onRemoveCard={onRemoveCard} />)}
      {items.map((a) => <Chip key={a.key} a={a} n={a.image ? ++images : 0} {...act} />)}
    </ul>
  );
}
