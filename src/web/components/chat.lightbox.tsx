import { useEffect, useLayoutEffect, useRef, useState,type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, Minus, Pencil, Plus, RotateCcw, X } from "lucide-react";
import { attachmentUrl } from "../../attachments/attachments.types.ts";
import { fmtBytes, ImagePlaceholder, loadFailed } from "@/components/chat.images.tsx";
import { ScreenshotEditor } from "@/components/screenshot.editor.lazy.tsx";
import { usePictureAgain } from "@/lib/picture.again.ts";
import { contentOf, copyPng, copyProblem, drawingOf, dropDrawing, editedName, keepDrawing, keptOf, openProblem, pictureSource } from "@/lib/picture.edit.ts";
import type { History } from "@/lib/screenshot.annotate.ts";
import { exportPng, type Source } from "@/lib/screenshot.render.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { FULL_PICTURE, Z } from "@/lib/layers.ts";
import { lightboxAct, shownIndex, stepIndex } from "@/lib/lightbox.keys.ts";
import { doubleZoom, pinch, readZoom, settle, wheelFactor, ZOOM, zoomAbout, type Point, type View } from "@/lib/lightbox.zoom.ts";

/** One image the lightbox can show. */
export interface LightboxImage { key: string; mime: string; label: string; size?: number; /** Names this image in its list (two entries can share a file); the viewer follows it when the list changes. Default: `key`. */ id?: string; /** Names the bytes shown, where the same `id` or `key` can show others: a drawing stays with these. */ content?: string; /** A remote http(s) address to show instead of the stored attachment `key` names. */ src?: string; /** Its address lives only as long as the viewer, so there is no "Open original". */ noOriginal?: boolean; /** The name Download saves under, when `label` is words about the picture. */ file?: string }

const SAY = words(
  {
    copied: "Copied", edit: "Edit", resume: "Continue editing", editing: "Edit picture", viewer: (label: string) => `Image viewer: ${label}`, of: (at: number, all: number) => ` · ${at} of ${all}`,
    out: "Zoom out", level: "Zoom level", in: "Zoom in", fit: "Fit to screen", download: "Download", copy: "Copy image", original: "Open original in a new tab", close: "Close", prev: "Previous image", next: "Next image",
    enlarge: (name: string) => `Enlarge ${name}`,
    edited: "Edited", showOriginal: "Show original", showEdited: "Show edited", noResult: (why: string) => `Could not make the edited picture: ${why}`,
  },
  {
    copied: "Tersalin", edit: "Edit", resume: "Lanjut edit", editing: "Edit gambar", viewer: (label) => `Penampil gambar: ${label}`, of: (at, all) => ` · ${fmtInt(at)} dari ${fmtInt(all)}`,
    out: "Perkecil", level: "Tingkat zoom", in: "Perbesar", fit: "Pas di layar", download: "Download", copy: "Salin gambar", original: "Buka aslinya di tab baru", close: "Tutup", prev: "Gambar sebelumnya", next: "Gambar berikutnya",
    enlarge: (name) => `Perbesar ${name}`,
    edited: "Diedit", showOriginal: "Lihat asli", showEdited: "Lihat hasil edit", noResult: (why) => `Hasil edit tidak bisa dibuat: ${why}`,
  },
);

/** What a picture's drawing is kept under. */
const keptId = ({ id, key, content }: LightboxImage): string => (content ? `${id ?? key}#${content}` : id ?? key);
/** Tells apart the openings of pictures whose bytes could not be read. */
let unreadOpenings = 0;

/** The name of a button that opens a picture in the viewer. */
export const enlargeLabel = (name: string): string => SAY().enlarge(name);
/** A pointer that moved further than this (px) was a drag, not a click on the backdrop. */
const CLICK_SLOP_PX = 8;
/** How long a status note ("Copied") stays, in ms; a problem is a sentence, so it stays longer. */
const NOTE_MS = 2000;
const PROBLEM_MS = 8000;
const BTN = "inline-flex size-9 items-center justify-center rounded-md text-white/90 outline-hidden hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-white disabled:opacity-40 max-sm:size-11";
/** The viewer's toolbar button look (an icon button on the dark bar), for the buttons a caller adds with `actions`. */
export const LIGHTBOX_BTN = BTN;
const FIT: View = { zoom: 1, x: 0, y: 0 };

/** Copies the image to the clipboard; browsers take PNG only, so it is drawn to one. */
const copyImage = (url: string): Promise<void> => copyPng(pictureSource(url).then((source) => exportPng(source, [], Infinity, Infinity)));

/** The picture being edited, as it was when Edit was pressed, and where its editor goes. */
interface Editing { id: string; name: string; source: Source; host: Element }

/** Keeps what happens in the editor from the layers around the viewer: a portal's events still bubble to its React parents. */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
const KEPT_INSIDE = { onKeyDown: stop, onPointerDown: stop, onPointerMove: stop, onPointerUp: stop, onPointerCancel: stop, onClick: stop, onDoubleClick: stop };

interface LightboxProps {
  images: readonly LightboxImage[]; start: number; onClose: () => void;
  /** Extra buttons for the current image, before the zoom controls. */
  actions?: (image: LightboxImage, index: number) => ReactNode;
  /** Inside a layer that is already modal (the expanded dock panel): fills it and takes its keys, instead of opening a second dialog. */
  embedded?: boolean;
  /** False where the caller has its own way to draw on the picture. */
  edit?: boolean;
  /** False for private pictures: they are never offered to a manager's message box. */
  share?: boolean;
}

/** Full-screen viewer: zoom (buttons, wheel, pinch, double-click, + / - / 0), pan by dragging, previous/next (arrows), download, copy, open original, edit; Esc closes. */
export function Lightbox({ images, start, onClose, actions, embedded = false, edit = true, share = true }: LightboxProps) {
  const ids = images.map((i) => i.id ?? i.key);
  // The shown image is tracked by its id, so a list that grows, shrinks or reorders never moves the viewer to another image.
  const [shown, setShown] = useState(ids[start] ?? "");
  const lastIndex = useRef(start);
  const index = shownIndex(ids, shown, lastIndex.current);
  useEffect(() => {
    if (index === null) { onClose(); return; }
    lastIndex.current = index;
    if (ids[index] !== shown) { setShown(ids[index]!); refit(); }
  });
  const [view, setView] = useState<View>(FIT);
  const { zoom } = view;
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** True while the original is asked for although an edited picture exists. */
  const [original, setOriginal] = useState(false);
  /** True while the note says a copy worked: the Copy button shows a check mark. */
  const [copied, setCopied] = useState(false);
  /** Starts another picture from the beginning: fitted, loadable again, its edited version first, not yet copied. */
  const refit = () => { setView(FIT); setFailed(false); setOriginal(false); setCopied(false); };
  const image = images[index ?? 0];
  const id = image ? keptId(image) : "";
  const result = edit ? keptOf(id)?.png : undefined;
  const [address, setAddress] = useState<{ png: Blob; url: string } | null>(null);
  // Before paint, so the original is never on screen while the edited picture's address is made.
  useLayoutEffect(() => {
    if (!result) return;
    const made = URL.createObjectURL(result);
    setAddress({ png: result, url: made });
    return () => URL.revokeObjectURL(made);
  }, [result]);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const press = useRef({ backdrop: false, moved: 0 });
  const closeRef = useRef<HTMLButtonElement>(null);
  const go = (d: number) => { if (index !== null) setShown(ids[stepIndex(index, d, images.length)]!); refit(); };
  /** The picture's fitted size, the room around it and where that room's centre is, as laid out now. */
  const measure = () => {
    const stage = stageRef.current;
    const img = imgRef.current;
    const r = stage?.getBoundingClientRect?.();
    return {
      pic: { w: img?.offsetWidth ?? 0, h: img?.offsetHeight ?? 0 }, box: { w: stage?.clientWidth ?? 0, h: stage?.clientHeight ?? 0 },
      natural: { w: img?.naturalWidth ?? 0, h: img?.naturalHeight ?? 0 }, centre: { x: r ? r.left + r.width / 2 : 0, y: r ? r.top + r.height / 2 : 0 },
    };
  };
  /** Zooms by a factor, toward the screen point `at` (else the middle). */
  const zoomBy = (factor: number, at?: Point) => {
    const m = measure();
    setView((v) => zoomAbout(v, v.zoom * factor, at ? at.x - m.centre.x : 0, at ? at.y - m.centre.y : 0, m.pic, m.box));
  };
  const fit = () => setView(FIT);
  // The first step up from a fitted tall picture is its full width, with its top showing.
  const zoomIn = () => {
    const m = measure();
    const read = readZoom(m.natural, m.pic, m.box);
    if (zoom === 1 && read > ZOOM.step) setView(settle({ zoom: read, x: 0, y: Infinity }, m.pic, m.box));
    else zoomBy(ZOOM.step);
  };
  const zoomOut = () => zoomBy(1 / ZOOM.step);
  /** The note's timer; null once the viewer is closed, when a late note is not shown. */
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null | undefined>(undefined);
  const say = (text: string, ms = NOTE_MS, done = false) => {
    if (noteTimer.current === null) return;
    clearTimeout(noteTimer.current);
    setNote(text);
    setCopied(done);
    noteTimer.current = setTimeout(() => { setNote(null); setCopied(false); }, ms);
  };
  const [editing, setEditing] = useState<Editing | null>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const again = usePictureAgain();
  /** The picture on screen, and the one Edit is loading: a slow load must not open over another picture or a closed viewer. */
  const onScreen = useRef("");
  onScreen.current = index === null ? "" : id;
  const loading = useRef<string | null>(null);
  /** The editor being left while its picture is made, and the pictures whose taken drawing goes with this viewer. */
  const leaving = useRef<Editing | null>(null);
  const takenHere = useRef(new Set<string>());

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    if (noteTimer.current === null) noteTimer.current = undefined;
    return () => {
      clearTimeout(noteTimer.current ?? undefined);
      noteTimer.current = null;
      loading.current = null;
      for (const id of takenHere.current) if (keptOf(id)?.taken) dropDrawing(id);
      before?.focus();
    };
  }, []);
  // True when the key was the viewer's.
  const handleKey = (e: Pick<KeyboardEvent, "key" | "preventDefault">): boolean => {
    const act = editing ? null : lightboxAct(e.key);
    if (!act) return false;
    e.preventDefault();
    if (act === "close") onClose();
    else if (act === "prev") go(-1);
    else if (act === "next") go(1);
    else if (act === "zoomIn") zoomIn();
    else if (act === "zoomOut") zoomOut();
    else fit();
    return true;
  };
  useEffect(() => {
    if (embedded || inside) return;
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });
  // Opened from a modal window: only what is inside that dialog is above it and takes clicks, so the viewer goes in there.
  const [inside] = useState(() => (embedded || typeof document === "undefined" ? null : document.activeElement?.closest?.("dialog[open]") ?? null));
  // Embedded or in a window: the key stops here, so the layer around it (it closes on Esc, walks on arrows) never sees it.
  const onLayerKey = (e: ReactKeyboardEvent) => { if (handleKey(e)) e.stopPropagation(); };

  // A native listener: React's wheel listener is passive, so it cannot stop the browser from zooming the whole page on a trackpad pinch.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); zoomBy(wheelFactor(e.deltaY, e.ctrlKey), { x: e.clientX, y: e.clientY }); };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  });

  // The stage captures the pointer, so clicks and double clicks land on it: where the press started says what was meant.
  const onDown = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest("button")) return;
    if (pointers.current.size === 0) press.current = { backdrop: e.target === e.currentTarget, moved: 0 };
    else press.current.backdrop = false;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    const last = pointers.current.get(e.pointerId);
    if (!last) return;
    const before = [...pointers.current.values()];
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const after = [...pointers.current.values()];
    press.current.moved += Math.hypot(e.clientX - last.x, e.clientY - last.y);
    const m = measure();
    setView((v) => pinch(v, before, after, m.centre, m.pic, m.box));
  };
  const onUp = (e: ReactPointerEvent) => { pointers.current.delete(e.pointerId); };
  const onDouble = (e: ReactMouseEvent) => {
    if (press.current.backdrop || (e.target as Element).closest("button")) return;
    if (zoom > 1) { fit(); return; }
    const m = measure();
    zoomBy(doubleZoom(readZoom(m.natural, m.pic, m.box)), { x: e.clientX, y: e.clientY });
  };
  // Every hook is above: an emptied list renders nothing while the effect closes the viewer.
  if (!image || index === null) return null;
  const url = image.src ?? attachmentUrl(image.key);
  const t = SAY();
  const edited = original ? undefined : result;
  /** What is on screen, and what Download saves. */
  const src = !edited ? url : address?.png === edited ? address.url : undefined;
  const size = edited ? edited.size : image.size;
  const file = image.file ?? image.label;
  const copy = () => (edited ? copyPng(Promise.resolve(edited)) : copyImage(url)).then(() => say(t.copied, NOTE_MS, onScreen.current === id), (e: unknown) => say(copyProblem(e), PROBLEM_MS));
  const many = images.length > 1;
  const openEditor = () => {
    if (editing || loading.current === id) return;
    loading.current = id;
    const wanted = () => loading.current === id && onScreen.current === id;
    const done = () => { if (loading.current === id) loading.current = null; };
    pictureSource(url).then(
      // Found now, not at the first render: a modal window around an embedded viewer opens after it. Only what is inside one takes clicks.
      (source) => { if (wanted()) setEditing({ id, source, name: file, host: stageRef.current?.closest("dialog[open]") ?? inside ?? document.body }); done(); },
      (e: unknown) => { if (wanted()) say(openProblem(e, "edit"), PROBLEM_MS); done(); },
    );
  };
  const closeEditor = (drawing: History, taken: boolean) => {
    if (!editing || leaving.current === editing) return;
    const done = () => {
      setEditing(null);
      refit();
      requestAnimationFrame(() => editRef.current?.focus());
    };
    if (drawing.now.length === 0) { dropDrawing(editing.id); done(); return; }
    const entry = keepDrawing(editing.id, drawing, taken);
    if (entry.taken) takenHere.current.add(editing.id);
    if (entry.png) { done(); return; }
    // The editor stays until the picture is there, so the original never shows in between.
    leaving.current = editing;
    exportPng(editing.source, drawing.now, Infinity, Infinity).then(
      (png) => { entry.png = png; done(); },
      (e: unknown) => { done(); say(SAY().noResult((e as Error).message), PROBLEM_MS); },
    );
  };
  const attach = share && again ? (png: Blob, drawing: History) => {
    if (!editing) return;
    setEditing(null);
    onClose();
    const refused = again(new File([png], editedName(editing.name), { type: "image/png" })) === false;
    // Dropped also when refused, then kept anew: one copied earlier would still leave with this viewer.
    dropDrawing(editing.id);
    if (!refused || drawing.now.length === 0) return;
    const entry = keepDrawing(editing.id, drawing);
    // The one made for the box shows the edit at once; it is scaled to the box's limit, so the full one takes its place.
    entry.png = png;
    exportPng(editing.source, drawing.now, Infinity, Infinity).then(
      (full) => { if (keptOf(editing.id) === entry) entry.png = full; },
      (e: unknown) => console.warn(`viewer: could not remake a kept edit at full size: ${(e as Error).message}`),
    );
  } : undefined;
  const hidden = editing ? " invisible" : "";

  const layer = (
    <div {...FULL_PICTURE} {...(embedded ? { role: "region", onKeyDown: onLayerKey, className: `flex min-h-0 flex-1 flex-col rounded-lg bg-black/90 text-white${hidden}` } : { role: "dialog", "aria-modal": true, onKeyDown: inside ? onLayerKey : undefined, className: `fixed inset-0 ${Z.toast} flex flex-col bg-black/90 text-white${hidden}` })} aria-label={t.viewer(image.label)}>
      {/* On a phone the icon buttons (all but the `order-last` ones, callers' too) share the first row, Close last. */}
      <div className="flex flex-wrap items-center gap-1 rounded-t-[inherit] bg-black p-2 max-sm:[&>:not([class*=order-last])]:w-auto max-sm:[&>:not([class*=order-last])]:min-w-6 max-sm:[&>:not([class*=order-last])]:flex-1">
        {/* Ends the phone's first row, so nothing worded slips in after Close. */}
        <span aria-hidden className="-mt-1 basis-full max-sm:order-last sm:hidden" />
        {/* The name gives way first; what follows it stays whole. With an edited picture the line has a row to itself on a phone. */}
        <p className={`flex min-w-0 flex-1 overflow-hidden px-2 text-sm max-sm:order-last ${result ? "max-sm:basis-full" : "max-sm:basis-1/2"}`} aria-live="polite">
          <span className="min-w-0 truncate">{image.label}</span>
          <span className="shrink-0 whitespace-pre">{edited && ` · ${t.edited}`}{size !== undefined && ` · ${fmtBytes(size)}`}{many && t.of(index + 1, images.length)}</span>
        </p>
        {actions?.(image, index)}
        {edit && !failed && <button ref={editRef} type="button" className={`${BTN} w-auto gap-1.5 px-2.5 text-sm max-sm:order-last max-sm:w-auto`} onClick={openEditor}><Pencil aria-hidden className="size-4" />{drawingOf(id) ? t.resume : t.edit}</button>}
        {result && <button type="button" className={`${BTN} w-auto px-2.5 text-sm max-sm:order-last max-sm:w-auto`} onClick={() => { refit(); setOriginal(!original); }}>{original ? t.showEdited : t.showOriginal}</button>}
        <button type="button" className={BTN} aria-label={t.out} onClick={zoomOut} disabled={zoom <= ZOOM.min}><Minus aria-hidden className="size-4" /></button>
        <span className="w-12 text-center text-xs tabular-nums max-sm:hidden" aria-label={t.level}>{Math.round(zoom * 100)}%</span>
        <button type="button" className={BTN} aria-label={t.in} onClick={zoomIn} disabled={zoom >= ZOOM.max}><Plus aria-hidden className="size-4" /></button>
        <button type="button" className={BTN} aria-label={t.fit} onClick={fit}><RotateCcw aria-hidden className="size-4" /></button>
        <a className={BTN} href={src} download={edited ? editedName(file) : file} aria-label={t.download}><Download aria-hidden className="size-4" /></a>
        <button type="button" className={BTN} aria-label={t.copy} onClick={copy}>{copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}</button>
        {!image.noOriginal && <a className={BTN} href={url} target="_blank" rel="noopener noreferrer" aria-label={t.original}><ExternalLink aria-hidden className="size-4" /></a>}
        <button ref={closeRef} type="button" className={BTN} aria-label={t.close} onClick={onClose}><X aria-hidden className="size-5" /></button>
      </div>
      <div ref={stageRef} className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onDoubleClick={onDouble} onClick={(e) => e.target === e.currentTarget && press.current.backdrop && press.current.moved < CLICK_SLOP_PX && onClose()}>
        {failed ? <ImagePlaceholder label={image.label} why={loadFailed()} className="size-64 border-white/30 bg-white/5 text-white/80" /> : (
          // A new element per address: a reused one would go on showing the old picture until the new one is decoded.
          <img ref={imgRef} key={src ?? image.key} src={src} alt={image.label} draggable={false} referrerPolicy={image.src ? "no-referrer" : undefined} onError={() => setFailed(true)}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${zoom})` }}
            className={`max-h-full max-w-full object-contain select-none ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`} />
        )}
        {many && <button type="button" className={`${BTN} absolute left-2`} aria-label={t.prev} onClick={() => go(-1)}><ChevronLeft aria-hidden className="size-6" /></button>}
        {many && <button type="button" className={`${BTN} absolute right-2`} aria-label={t.next} onClick={() => go(1)}><ChevronRight aria-hidden className="size-6" /></button>}
        {/* Over the picture, not below the stage: it must not resize the picture, nor take its clicks. Last, so a zoomed picture stays under it. */}
        {note && <p role="status" className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center text-center"><span className="max-w-[90%] rounded-md bg-black px-3 py-1.5 text-sm wrap-anywhere">{note}</span></p>}
      </div>
    </div>
  );
  return (
    <>
      {embedded ? layer : createPortal(layer, inside ?? document.body)}
      {editing && createPortal(
        <div className="contents" {...KEPT_INSIDE}>
          <ScreenshotEditor source={editing.source} name={editing.name} label={t.editing} start={drawingOf(editing.id)} onCancel={closeEditor} keeps onSend={attach} />
        </div>,
        editing.host,
      )}
    </>
  );
}

/** A picture already in memory. */
export interface BlobPicture { key: string; blob: Blob; label: string; size?: number; file?: string }

/**
 * The viewer over pictures held in memory. It makes its own addresses, so it keeps working when the preview that loaded a picture
 * drops its address; they are freed when the viewer closes. `pictures` must keep its identity between renders (useMemo).
 */
export function BlobLightbox({ pictures, start, onClose, embedded }: { pictures: readonly BlobPicture[]; start: string; onClose: () => void; embedded?: boolean }) {
  const [images, setImages] = useState<readonly LightboxImage[]>([]);
  useEffect(() => {
    let live = true;
    const made: string[] = [];
    // Shown once the bytes are named, so the original is never on screen before its kept edit.
    void Promise.all(pictures.map(async ({ key, blob, label, size, file }) => {
      const named = await contentOf(blob).then((content) => ({ content }), (e: unknown) => {
        console.warn(`viewer: could not read a picture: ${(e as Error).message}`);
        return { id: `${key}#unread-${++unreadOpenings}` };
      });
      return { blob, image: { key, label, size, file, mime: blob.type, noOriginal: true, ...named } };
    })).then((read) => {
      if (!live) return;
      setImages(read.map(({ blob, image }) => {
        const src = URL.createObjectURL(blob);
        made.push(src);
        return { ...image, src };
      }));
    });
    return () => { live = false; made.forEach((url) => URL.revokeObjectURL(url)); };
  }, [pictures]);
  return images.length ? <Lightbox images={images} start={Math.max(0, images.findIndex((i) => i.key === start))} onClose={onClose} embedded={embedded} /> : null;
}
