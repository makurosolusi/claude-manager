import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Copy, Download, ExternalLink, Minus, Plus, RotateCcw, X } from "lucide-react";
import { attachmentUrl } from "../../attachments/attachments.types.ts";
import { fmtBytes, ImagePlaceholder, loadFailed } from "@/components/chat.images.tsx";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { FULL_PICTURE, Z } from "@/lib/layers.ts";
import { lightboxAct, shownIndex, stepIndex } from "@/lib/lightbox.keys.ts";

/** One image the lightbox can show. */
export interface LightboxImage { key: string; mime: string; label: string; size?: number; /** Names this image in its list (two entries can share a file); the viewer follows it when the list changes. Default: `key`. */ id?: string; /** A remote http(s) address to show instead of the stored attachment `key` names. */ src?: string }

const SAY = words(
  {
    copied: "Copied", noCopy: (why: string) => `Could not copy: ${why}`, viewer: (label: string) => `Image viewer: ${label}`, of: (at: number, all: number) => ` · ${at} of ${all}`,
    out: "Zoom out", level: "Zoom level", in: "Zoom in", fit: "Fit to screen", download: "Download", copy: "Copy image", original: "Open original in a new tab", close: "Close", prev: "Previous image", next: "Next image",
  },
  {
    copied: "Tersalin", noCopy: (why) => `Tidak bisa menyalin: ${why}`, viewer: (label) => `Penampil gambar: ${label}`, of: (at, all) => ` · ${fmtInt(at)} dari ${fmtInt(all)}`,
    out: "Perkecil", level: "Tingkat zoom", in: "Perbesar", fit: "Pas di layar", download: "Unduh", copy: "Salin gambar", original: "Buka aslinya di tab baru", close: "Tutup", prev: "Gambar sebelumnya", next: "Gambar berikutnya",
  },
);

const ZOOM ={ min: 1, max: 8, step: 1.5, double: 2.5 } as const;
/** How long a status note ("Copied") stays, in ms. */
const NOTE_MS = 2000;
const BTN = "inline-flex size-9 items-center justify-center rounded-md text-white/90 outline-hidden hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-white disabled:opacity-40 max-sm:size-11";
/** The viewer's toolbar button look (an icon button on the dark bar), for the buttons a caller adds with `actions`. */
export const LIGHTBOX_BTN = BTN;
const clampZoom = (z: number) => Math.min(ZOOM.max, Math.max(ZOOM.min, z));

/** Copies the image to the clipboard; browsers take PNG only, so another type is drawn to a canvas first. */
async function copyImage(url: string): Promise<void> {
  const blob = await (await fetch(url)).blob();
  const png = blob.type === "image/png" ? blob : await new Promise<Blob>((resolve, reject) => {
    createImageBitmap(blob).then((bmp) => {
      const c = document.createElement("canvas");
      Object.assign(c, { width: bmp.width, height: bmp.height });
      c.getContext("2d")!.drawImage(bmp, 0, 0);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("the browser could not convert it to PNG"))), "image/png");
    }, reject);
  });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

interface LightboxProps {
  images: readonly LightboxImage[]; start: number; onClose: () => void;
  /** Extra buttons for the current image, before the zoom controls. */
  actions?: (image: LightboxImage, index: number) => ReactNode;
  /** Inside a layer that is already modal (the expanded dock panel): fills it and takes its keys, instead of opening a second dialog. */
  embedded?: boolean;
}

/** Full-screen viewer: zoom (buttons, wheel, double-click, + / - / 0), pan by dragging, previous/next (arrows), download, copy, open original; Esc closes. */
export function Lightbox({ images, start, onClose, actions, embedded = false }: LightboxProps) {
  const ids = images.map((i) => i.id ?? i.key);
  // The shown image is tracked by its id, so a list that grows, shrinks or reorders never moves the viewer to another image.
  const [shown, setShown] = useState(ids[start] ?? "");
  const lastIndex = useRef(start);
  const index = shownIndex(ids, shown, lastIndex.current);
  useEffect(() => {
    if (index === null) { onClose(); return; }
    lastIndex.current = index;
    if (ids[index] !== shown) { setShown(ids[index]!); setZoom(1); setPan({ x: 0, y: 0 }); setFailed(false); }
  });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const image = images[index ?? 0];
  const go = (d: number) => { if (index !== null) setShown(ids[stepIndex(index, d, images.length)]!); setZoom(1); setPan({ x: 0, y: 0 }); setFailed(false); };
  const zoomTo = (z: number) => { const next = clampZoom(z); setZoom(next); if (next === 1) setPan({ x: 0, y: 0 }); };
  const say = (text: string) => { setNote(text); setTimeout(() => setNote(null), NOTE_MS); };

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => before?.focus();
  }, []);
  // True when the key was the viewer's.
  const handleKey = (e: Pick<KeyboardEvent, "key" | "preventDefault">): boolean => {
    const act = lightboxAct(e.key);
    if (!act) return false;
    e.preventDefault();
    if (act === "close") onClose();
    else if (act === "prev") go(-1);
    else if (act === "next") go(1);
    else if (act === "zoomIn") zoomTo(zoom * ZOOM.step);
    else if (act === "zoomOut") zoomTo(zoom / ZOOM.step);
    else zoomTo(1);
    return true;
  };
  useEffect(() => {
    if (embedded) return;
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });
  // Embedded: the key stops here, so the layer around it (it closes on Esc) never sees the Esc that closed the viewer.
  const onLayerKey = (e: ReactKeyboardEvent) => { if (handleKey(e)) e.stopPropagation(); };

  const onWheel = (e: ReactWheelEvent) => zoomTo(zoom * (e.deltaY < 0 ? ZOOM.step : 1 / ZOOM.step));
  const onDown = (e: ReactPointerEvent) => { if (zoom > 1) { drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y }; e.currentTarget.setPointerCapture(e.pointerId); } };
  const onMove = (e: ReactPointerEvent) => { if (drag.current) setPan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }); };
  // Every hook is above: an emptied list renders nothing while the effect closes the viewer.
  if (!image || index === null) return null;
  const url = image.src ?? attachmentUrl(image.key);
  const t = SAY();
  const copy = () => copyImage(url).then(() => say(t.copied), (e: unknown) => say(t.noCopy((e as Error).message)));
  const many = images.length > 1;

  const view = (
    <div {...FULL_PICTURE} {...(embedded ? { role: "region", onKeyDown: onLayerKey, className: "flex min-h-0 flex-1 flex-col rounded-lg bg-black/90 text-white" } : { role: "dialog", "aria-modal": true, className: `fixed inset-0 ${Z.toast} flex flex-col bg-black/90 text-white` })} aria-label={t.viewer(image.label)}>
      <div className="flex flex-wrap items-center gap-1 p-2">
        {/* On a phone the name goes under the buttons, so all of them, Close last, fit one row; a worded button may stand beside it there. */}
        <p className="min-w-0 flex-1 truncate px-2 text-sm max-sm:order-last max-sm:basis-1/2" aria-live="polite">{image.label}{image.size !== undefined && ` · ${fmtBytes(image.size)}`}{many && t.of(index + 1, images.length)}</p>
        {actions?.(image, index)}
        <button type="button" className={BTN} aria-label={t.out}onClick={() => zoomTo(zoom / ZOOM.step)} disabled={zoom <= ZOOM.min}><Minus aria-hidden className="size-4" /></button>
        <span className="w-12 text-center text-xs tabular-nums max-sm:hidden" aria-label={t.level}>{Math.round(zoom * 100)}%</span>
        <button type="button" className={BTN} aria-label={t.in}onClick={() => zoomTo(zoom * ZOOM.step)} disabled={zoom >= ZOOM.max}><Plus aria-hidden className="size-4" /></button>
        <button type="button" className={BTN} aria-label={t.fit} onClick={() => zoomTo(1)}><RotateCcw aria-hidden className="size-4" /></button>
        <a className={BTN} href={url} download={image.label} aria-label={t.download}><Download aria-hidden className="size-4" /></a>
        <button type="button" className={BTN} aria-label={t.copy} onClick={copy}><Copy aria-hidden className="size-4" /></button>
        <a className={BTN} href={url} target="_blank" rel="noopener noreferrer" aria-label={t.original}><ExternalLink aria-hidden className="size-4" /></a>
        <button ref={closeRef} type="button" className={BTN} aria-label={t.close}onClick={onClose}><X aria-hidden className="size-5" /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden" onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => (drag.current = null)}
        onClick={(e) => e.target === e.currentTarget && onClose()}>
        {failed ? <ImagePlaceholder label={image.label} why={loadFailed()}className="size-64 border-white/30 bg-white/5 text-white/80" /> : (
          <img key={image.key} src={url} alt={image.label} draggable={false} referrerPolicy={image.src ? "no-referrer" : undefined} onError={() => setFailed(true)} onDoubleClick={() => zoomTo(zoom > 1 ? 1 : ZOOM.double)}
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            className={`max-h-full max-w-full object-contain select-none ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`} />
        )}
        {many && <button type="button" className={`${BTN} absolute left-2`} aria-label={t.prev}onClick={() => go(-1)}><ChevronLeft aria-hidden className="size-6" /></button>}
        {many && <button type="button" className={`${BTN} absolute right-2`} aria-label={t.next}onClick={() => go(1)}><ChevronRight aria-hidden className="size-6" /></button>}
      </div>
      {note && <p role="status" className="pb-3 text-center text-sm">{note}</p>}
    </div>
  );
  return embedded ? view : createPortal(view, document.body);
}
