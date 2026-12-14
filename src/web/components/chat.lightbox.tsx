import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Copy, Download, ExternalLink, Minus, Plus, RotateCcw, X } from "lucide-react";
import { attachmentUrl } from "../../attachments/attachments.types.ts";
import { fmtBytes, ImagePlaceholder, LOAD_FAILED } from "@/components/chat.images.tsx";
import { Z } from "@/lib/layers.ts";

/** One image the lightbox can show. */
export interface LightboxImage { key: string; mime: string; label: string; size?: number }

const ZOOM = { min: 1, max: 8, step: 1.5, double: 2.5 } as const;
/** How long a status note ("Copied") stays, in ms. */
const NOTE_MS = 2000;
const BTN = "inline-flex size-9 items-center justify-center rounded-md text-white/90 outline-hidden hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-white disabled:opacity-40 max-sm:size-11";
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

/** Full-screen viewer: zoom (buttons, wheel, double-click, + / - / 0), pan by dragging, previous/next (arrows), download, copy, open original; Esc closes. */
export function Lightbox({ images, start, onClose }: { images: readonly LightboxImage[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const image = images[index]!;
  const url = attachmentUrl(image.key);
  const go = (d: number) => { setIndex((i) => (i + d + images.length) % images.length); setZoom(1); setPan({ x: 0, y: 0 }); setFailed(false); };
  const zoomTo = (z: number) => { const next = clampZoom(z); setZoom(next); if (next === 1) setPan({ x: 0, y: 0 }); };
  const say = (text: string) => { setNote(text); setTimeout(() => setNote(null), NOTE_MS); };

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => before?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act: Record<string, () => void> = { Escape: onClose, ArrowLeft: () => go(-1), ArrowRight: () => go(1), "+": () => zoomTo(zoom * ZOOM.step), "=": () => zoomTo(zoom * ZOOM.step), "-": () => zoomTo(zoom / ZOOM.step), "0": () => zoomTo(1) };
      const f = act[e.key];
      if (!f) return;
      e.preventDefault();
      f();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onWheel = (e: ReactWheelEvent) => zoomTo(zoom * (e.deltaY < 0 ? ZOOM.step : 1 / ZOOM.step));
  const onDown = (e: ReactPointerEvent) => { if (zoom > 1) { drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y }; e.currentTarget.setPointerCapture(e.pointerId); } };
  const onMove = (e: ReactPointerEvent) => { if (drag.current) setPan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }); };
  const copy = () => copyImage(url).then(() => say("Copied"), (e: unknown) => say(`Could not copy: ${(e as Error).message}`));
  const many = images.length > 1;

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`Image viewer: ${image.label}`} className={`fixed inset-0 ${Z.toast} flex flex-col bg-black/90 text-white`}>
      <div className="flex items-center gap-1 p-2">
        <p className="min-w-0 flex-1 truncate px-2 text-sm" aria-live="polite">{image.label}{image.size !== undefined && ` · ${fmtBytes(image.size)}`}{many && ` · ${index + 1} of ${images.length}`}</p>
        <button type="button" className={BTN} aria-label="Zoom out" onClick={() => zoomTo(zoom / ZOOM.step)} disabled={zoom <= ZOOM.min}><Minus aria-hidden className="size-4" /></button>
        <span className="w-12 text-center text-xs tabular-nums" aria-label="Zoom level">{Math.round(zoom * 100)}%</span>
        <button type="button" className={BTN} aria-label="Zoom in" onClick={() => zoomTo(zoom * ZOOM.step)} disabled={zoom >= ZOOM.max}><Plus aria-hidden className="size-4" /></button>
        <button type="button" className={BTN} aria-label="Fit to screen" onClick={() => zoomTo(1)}><RotateCcw aria-hidden className="size-4" /></button>
        <a className={BTN} href={url} download={image.label} aria-label="Download"><Download aria-hidden className="size-4" /></a>
        <button type="button" className={BTN} aria-label="Copy image" onClick={copy}><Copy aria-hidden className="size-4" /></button>
        <a className={BTN} href={url} target="_blank" rel="noopener noreferrer" aria-label="Open original in a new tab"><ExternalLink aria-hidden className="size-4" /></a>
        <button ref={closeRef} type="button" className={BTN} aria-label="Close" onClick={onClose}><X aria-hidden className="size-5" /></button>
      </div>
      <div className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden" onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => (drag.current = null)}
        onClick={(e) => e.target === e.currentTarget && onClose()}>
        {failed ? <ImagePlaceholder label={image.label} why={LOAD_FAILED} className="size-64 border-white/30 bg-white/5 text-white/80" /> : (
          <img key={image.key} src={url} alt={image.label} draggable={false} onError={() => setFailed(true)} onDoubleClick={() => zoomTo(zoom > 1 ? 1 : ZOOM.double)}
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            className={`max-h-full max-w-full object-contain select-none ${zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`} />
        )}
        {many && <button type="button" className={`${BTN} absolute left-2`} aria-label="Previous image" onClick={() => go(-1)}><ChevronLeft aria-hidden className="size-6" /></button>}
        {many && <button type="button" className={`${BTN} absolute right-2`} aria-label="Next image" onClick={() => go(1)}><ChevronRight aria-hidden className="size-6" /></button>}
      </div>
      {note && <p role="status" className="pb-3 text-center text-sm">{note}</p>}
    </div>,
    document.body,
  );
}
