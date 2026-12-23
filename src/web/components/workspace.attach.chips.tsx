import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, File as FileIcon, Image as ImageIcon, Pencil, Undo2, X } from "lucide-react";
import { Lightbox, LIGHTBOX_BTN } from "@/components/chat.lightbox.tsx";
import { ScreenshotEditor } from "@/components/screenshot.editor.tsx";
import { isGenericName } from "../../attachments/picture.marks.ts";
import type { Source } from "@/lib/screenshot.render.ts";
import type { Attachment } from "@/lib/workspace.attach.ts";

/** What names a chip: its file name, or null when an image has a generic paste name (the chip then shows no name). */
export const chipName = (a: Pick<Attachment, "name" | "image">): string | null => (a.image && isGenericName(a.name) ? null : a.name);

/** A chip's own buttons: a 44 px target on phones. */
const SMALL = "inline-flex size-7 items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11";
const NO_DRAW = "This picture could not be opened.";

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
  const label = shown ?? `image ${n}`;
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
    <li className="flex shrink-0 items-center gap-1 rounded-lg border bg-background p-0.5 text-xs" data-status={a.status}>
      {preview
        ? <button type="button" aria-label={`Open ${label}`} onClick={() => setOpen(true)} className="size-8 shrink-0 overflow-hidden rounded-md outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11"><img src={preview} alt="" draggable={false} className="size-full object-cover" /></button>
        : <Icon aria-hidden className={a.status === "error" ? "ml-1 size-4 shrink-0 text-destructive" : "ml-1 size-4 shrink-0 text-muted-foreground"} />}
      {(shown || noPreview || noDraw || a.status === "uploading" || a.status === "error") && (
        <span className="flex min-w-0 flex-col">
          {shown && <span title={shown} className={`${a.image ? "max-w-24" : "max-w-40"} truncate font-medium`}>{shown}</span>}
          {noPreview && <span className="max-w-40 truncate text-muted-foreground">{shown ? "Preview not available" : `Image ${n} (preview not available)`}</span>}
          {noDraw && <span role="alert" className="max-w-40 truncate text-destructive" title={NO_DRAW}>{NO_DRAW}</span>}
          {a.status === "uploading" && <span role="progressbar" aria-label={`Uploading ${label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={a.progress} className="mt-0.5 h-1 w-24 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${a.progress}%` }} /></span>}
          {a.status === "error" && <span role="alert" className="max-w-40 truncate text-destructive">{a.error}</span>}
        </span>
      )}
      <span className="flex items-center">
        {/* Pressing the number must not take the cursor out of the text: that is where the mark goes. */}
        {n > 0 && (
          <button type="button" aria-label={`Insert image ${n} in the text`} title={`Insert image ${n} in the text`} disabled={a.status === "error"} onMouseDown={(e) => e.preventDefault()} onClick={() => onInsert(n)} className={`${SMALL} disabled:pointer-events-none disabled:opacity-60`}>
            <span aria-hidden className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border bg-secondary px-1 font-semibold text-secondary-foreground tabular-nums">{n}</span>
          </button>
        )}
        {drawable && <button ref={pencil} type="button" aria-label={`Draw on ${label}`} title="Draw on it" onClick={draw} className={SMALL}><Pencil aria-hidden className="size-3.5" /></button>}
        {a.original && <button type="button" aria-label={`Undo drawing on ${label}`} title="Undo drawing" onClick={undo} className={SMALL}><Undo2 aria-hidden className="size-3.5" /></button>}
        <button type="button" aria-label={`Remove ${label}`} onClick={() => onRemove(a.key)} className={SMALL}>
          <X aria-hidden className="size-3.5" />
        </button>
      </span>
      {open && preview && (
        <Lightbox images={[{ key: a.key, mime: "image/*", label, src: preview }]} start={0} onClose={() => setOpen(false)}
          actions={() => <>
            {drawable && <button type="button" aria-label="Draw on it" title="Draw on it" onClick={draw} className={LIGHTBOX_BTN}><Pencil aria-hidden className="size-4" /></button>}
            {a.original && <button type="button" aria-label="Undo drawing" title="Undo drawing" onClick={undo} className={LIGHTBOX_BTN}><Undo2 aria-hidden className="size-4" /></button>}
          </>} />
      )}
      {canvas && createPortal(
        <ScreenshotEditor source={canvas} draw={{ tool: "circle", sendLabel: "Use this picture", label: `Draw on ${label}` }} onCancel={close} onSend={(png) => { onDraw(a.key, png); close(); }} />,
        document.body,
      )}
    </li>
  );
}

/** The files on the message being written: one low row that scrolls sideways and shows what was added last. */
export function AttachmentChips({ items, ...act }: { items: readonly Attachment[] } & ChipActions) {
  const row = useRef<HTMLUListElement>(null);
  const count = useRef(0);
  useEffect(() => {
    if (items.length > count.current) row.current?.scrollTo({ left: row.current.scrollWidth });
    count.current = items.length;
  }, [items.length]);
  if (items.length === 0) return null;
  let images = 0;
  return <ul ref={row} aria-label="Attachments" className="flex gap-1.5 overflow-x-auto overscroll-x-contain px-3 pt-3 pb-1">{items.map((a) => <Chip key={a.key} a={a} n={a.image ? ++images : 0} {...act} />)}</ul>;
}
