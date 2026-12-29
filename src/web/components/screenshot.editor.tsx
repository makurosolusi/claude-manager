import { useEffect, useMemo, useRef, useState, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent } from "react";
import { ScreenshotToolbar } from "@/components/screenshot.toolbar.tsx";
import { COLORS, commit, cropIndex, cropOf, emptyHistory, factorOf, nextNumber, pushShape, redo, replaceAt, undo, type History, type MarkSize, type Pt, type Shape, type Tool } from "@/lib/screenshot.annotate.ts";
import { cursorFor, fitRatio, hitHandle, hitTest, inRect } from "@/lib/screenshot.geometry.ts";
import { dragShapes, press, selectedIndex, type Drag, type Selection } from "@/lib/screenshot.gesture.ts";
import { overlay } from "@/lib/screenshot.overlay.ts";
import { exportPng, fontFor, paint, textSizeFor, type Source } from "@/lib/screenshot.render.ts";
import { copyPng, copyProblem, editedName, saveFile } from "@/lib/picture.edit.ts";
import { IMAGE_MAX_BYTES } from "@/lib/workspace.attach.ts";
import { FULL_PICTURE, Z } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";

export { TOOLBAR } from "@/components/screenshot.toolbar.tsx";

/** How close, in screen pixels, a press must be to a handle or line: 24 px targets for a mouse, 44 px for pen and finger. */
const HIT_RADIUS = { mouse: 12, touch: 22 };
/** Screen pixels a pointer may wobble and still count as a click. */
const CLICK_SLOP = 3;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const SAY = words(
  { title: "Annotate screenshot", picture: "Screenshot", text: "Annotation text", noPicture: (why: string) => `Could not prepare the picture: ${why}` },
  { title: "Coret-coret screenshot", picture: "Screenshot", text: "Teks anotasi", noPicture: (why) => `Gambar tidak bisa disiapkan: ${why}` },
);
/** How long Copy says "Copied", in ms. */
const COPIED_MS = 2000;

type Props = {
  source: Source;
  /** `taken`: the drawing as it is now was copied or downloaded. */
  onCancel: (drawing: History, taken: boolean) => void;
  /** The caller keeps the drawing after `onCancel`. */
  keeps?: boolean;
  /** The finishing button's action; without it there is no such button. */
  onSend?: (png: Blob, drawing: History) => void;
  /** A drawing to go on with. */
  start?: History;
  /** The picture's file name, for Download. */
  name?: string;
  /** The dialog's name. */
  label?: string;
  /** Opened to draw on a picture that is in the message already: starts with this tool instead of Crop, and says so on its button. */
  draw?: { tool: Tool; sendLabel: string; label: string };
};
type Typing = { at: Pt; value: string; index: number | null; color: string; size?: MarkSize };
/** The editor opens as if Crop had just been chosen, so the first drag crops. */
export const START = { tool: "crop", sel: "crop" } as const satisfies { tool: Tool; sel: Selection };

/** Full-screen annotation editor: draw on a screenshot, then Send gives back a PNG within the chat image limit. */
export function ScreenshotEditor({ source, onCancel, onSend, start, name = "screenshot.png", label, draw, keeps }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [tool, setTool] = useState<Tool>(draw?.tool ?? START.tool);
  const [color, setColor] = useState<string>(COLORS[0]);
  const [size, setSize] = useState<MarkSize>("m");
  const [hist, setHist] = useState(() => start ?? emptyHistory());
  const [sel, setSel] = useState<Selection>(draw ? null : START.sel);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [typing, setTyping] = useState<Typing | null>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  /** Screen pixels the canvas is wide, to convert hit areas and handle sizes. */
  const [shown, setShown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** The shapes that last left the editor, to tell whether the drawing changed since. */
  const taken = useRef<Shape[] | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const alive = useRef(true);
  const bounds = useMemo(() => ({ w: source.width, h: source.height }), [source]);
  const px = shown > 0 ? bounds.w / shown : 1;

  const shapes = useMemo(() => (drag ? dragShapes(drag, { bounds, ratio }) : hist.now), [drag, hist.now, bounds, ratio]);
  const picked = drag && drag.mode.type !== "draw" ? drag.mode.index : selectedIndex(shapes, sel);
  const textSize = () => textSizeFor(canvas.current?.getContext("2d"));

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; clearTimeout(copiedTimer.current); };
  }, []);

  useEffect(() => {
    root.current?.focus();
    const c = canvas.current;
    if (!c || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setShown(c.getBoundingClientRect().width));
    watch.observe(c);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    paint(ctx, source, typing?.index != null ? replaceAt(shapes, typing.index, null) : shapes);
    const drawn = drag?.mode.type === "draw" && drag.mode.tool === "blur" ? shapes.at(-1) : null;
    overlay(ctx, shapes, { px, selected: (picked === null || typing ? null : shapes[picked]) ?? null, drawing: drawn?.kind === "blur" && shapes !== drag?.base ? drawn.rect : null, textSize: textSizeFor(ctx) });
  }, [source, shapes, drag, picked, typing, px]);

  const pick = (t: Tool) => { setTool(t); setSel(t === "crop" ? "crop" : null); setHover(null); };
  const change = (next: Shape[], merge = false) => setHist((h) => commit(h, next, merge));
  const step = (walk: typeof undo) => { if (drag) return; setHist(walk); if (sel !== "crop") setSel(null); };
  const removeAt = (i: number) => { change(replaceAt(hist.now, i, null)); if (sel !== "crop") setSel(null); };
  const recolor = (c: string) => {
    setColor(c);
    const s = picked === null ? undefined : hist.now[picked];
    if (picked !== null && s && "color" in s) change(replaceAt(hist.now, picked, { ...s, color: c }));
  };
  const rescale = (next: MarkSize) => {
    setSize(next);
    const s = picked === null ? undefined : hist.now[picked];
    // A mark without a size already looks small: no undo step for nothing.
    if (picked !== null && s && "color" in s && factorOf(s.size) !== factorOf(next)) change(replaceAt(hist.now, picked, { ...s, size: next }));
  };
  const reshape = (next: number | null) => {
    setRatio(next);
    const i = cropIndex(hist.now), s = hist.now[i];
    if (next && s?.kind === "crop") change(replaceAt(hist.now, i, { kind: "crop", rect: fitRatio(s.rect, next, bounds) }));
  };

  const close = () => onCancel(hist, taken.current === hist.now);
  const failed = (e: unknown) => setError(SAY().noPicture((e as Error).message));
  /** The whole picture at its own size: nothing limits what is copied or saved. */
  const fullPng = () => exportPng(source, hist.now, Infinity, Infinity);
  const copy = () => {
    const shapes = hist.now;
    setError(null);
    copyPng(fullPng()).then(() => {
      taken.current = shapes;
      setCopied(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
    }, (e: unknown) => setError(copyProblem(e)));
  };
  const download = () => {
    const shapes = hist.now;
    setError(null);
    fullPng().then((png) => { saveFile(png, editedName(name)); taken.current = shapes; }).catch(failed);
  };

  /** Runs what a key does; false when the key is not the editor's. */
  const handleKey = (e: KeyboardEvent): boolean => {
    if (e.key === "Escape") {
      if (drag) setDrag(null);
      else if (typing) setTyping(null);
      else if (picked !== null) setSel(null);
      else close();
      return true;
    }
    if (typing) return false;
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (mod && key === "z") { step(e.shiftKey ? redo : undo); return true; }
    if (mod && key === "c") { copy(); return true; }
    if (drag || picked === null) return false;
    if (e.key === "Delete" || e.key === "Backspace") { removeAt(picked); return true; }
    const arrow = ARROWS[e.key], s = hist.now[picked];
    if (!arrow || s?.kind !== "crop") return false;
    const far = e.shiftKey ? 10 : 1;
    const x = Math.min(bounds.w - s.rect.w, Math.max(0, s.rect.x + arrow[0] * far)), y = Math.min(bounds.h - s.rect.h, Math.max(0, s.rect.y + arrow[1] * far));
    change(replaceAt(hist.now, picked, { kind: "crop", rect: { ...s.rect, x, y } }), e.repeat);
    return true;
  };

  // Capture phase: a key the editor uses must not also reach the viewer or panel under it (Esc would close both).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (handleKey(e)) { e.preventDefault(); e.stopPropagation(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const at = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) / r.width) * bounds.w), y: Math.round(((e.clientY - r.top) / r.height) * bounds.h) };
  };
  const radiusFor = (e: RPointerEvent) => (e.pointerType === "mouse" ? HIT_RADIUS.mouse : HIT_RADIUS.touch) * (bounds.w / canvas.current!.getBoundingClientRect().width);

  const commitText = () => {
    if (!typing) return;
    const value = typing.value.trim() ? typing.value : null;
    const old = typing.index === null ? undefined : hist.now[typing.index];
    if (old?.kind === "text") {
      change(replaceAt(hist.now, typing.index!, value ? { ...old, text: value } : null));
      if (!value) setSel(null); // the index now names another mark
    } else if (value) {
      // Selected, so a colour or size pressed next changes this text.
      setSel(hist.now.length);
      setHist((h) => pushShape(h, { kind: "text", color: typing.color, size: typing.size, at: typing.at, text: value }));
    }
    setTyping(null);
  };

  const down = (e: RPointerEvent) => {
    // The stage around the canvas takes presses too, so a handle on the image edge keeps its whole hit area.
    const onCanvas = e.target === canvas.current;
    if (busy || drag || e.button !== 0 || (!onCanvas && e.target !== e.currentTarget)) return;
    if (typing) { commitText(); return; }
    const p = at(e);
    // preventDefault: the mousedown that follows would take focus from the new input and close it.
    if (tool === "text") { if (onCanvas) { e.preventDefault(); setSel(null); setTyping({ at: p, value: "", index: null, color, size }); } return; }
    if (tool === "number") { if (onCanvas) setHist((h) => pushShape(h, { kind: "number", color, size, at: p, n: nextNumber(h.now) })); return; }
    const started = press({ shapes: hist.now, tool, sel, color, size, p, radius: radiusFor(e), textSize: textSize() });
    if (!onCanvas && started.drag?.mode.type === "draw") return;
    setSel(started.sel);
    if (!started.drag) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ ...started.drag, id: e.pointerId });
  };

  const cursorAt = (p: Pt, radius: number): string | null => {
    if (tool !== "crop" && tool !== "select") return null;
    const s = picked === null ? undefined : shapes[picked];
    const handle = s && hitHandle(s, p, radius);
    if (handle) return cursorFor(handle);
    if (tool === "crop") { const r = cropOf(shapes); return r && inRect(r, p) ? "move" : null; }
    return hitTest(shapes, p, radius, textSize()) === null ? null : "move";
  };

  const move = (e: RPointerEvent) => {
    if (!drag) { setHover(cursorAt(at(e), radiusFor(e))); return; }
    if (e.pointerId !== drag.id) return;
    const p = at(e);
    const mode = drag.mode.type === "draw" && drag.mode.tool === "pen" ? { ...drag.mode, points: [...drag.mode.points, p] } : drag.mode;
    const moved = drag.moved || Math.hypot(p.x - drag.from.x, p.y - drag.from.y) >= CLICK_SLOP * px;
    setDrag({ ...drag, to: p, shift: e.shiftKey, moved, mode });
  };
  const up = (e: RPointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    change(shapes);
    setDrag(null);
    if (tool === "crop") setSel("crop");
  };

  const editText = (e: RMouseEvent) => {
    if (tool !== "select") return;
    const i = hitTest(hist.now, at(e), HIT_RADIUS.mouse * px, textSize());
    const s = i === null ? undefined : hist.now[i];
    if (s?.kind === "text") setTyping({ at: s.at, value: s.text, index: i, color: s.color, size: s.size });
  };

  const send = async (finish: (png: Blob, drawing: History) => void) => {
    setBusy(true);
    setError(null);
    try {
      const png = await exportPng(source, hist.now, IMAGE_MAX_BYTES);
      if (alive.current) finish(png, hist); // he may have closed the editor while it was prepared
    } catch (e) { failed(e); setBusy(false); }
  };
  const box = canvas.current?.getBoundingClientRect();
  const dragged = drag && drag.mode.type === "resize" ? cursorFor(drag.mode.handle) : drag?.mode.type === "move" ? "move" : null;
  const cursor = dragged ?? hover ?? (tool === "select" ? "default" : "crosshair");

  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-modal="true" {...FULL_PICTURE} aria-label={draw?.label ?? label ?? SAY().title} className={`fixed inset-0 ${Z.toast} flex flex-col bg-black/90 text-white outline-hidden`}>
      <ScreenshotToolbar
        tool={tool} onTool={pick} color={color} onColor={recolor} size={size} onSize={rescale}
        canUndo={hist.past.length > 0} canRedo={hist.future.length > 0} onUndo={() => step(undo)} onRedo={() => step(redo)}
        ratio={ratio} onRatio={reshape} crop={cropOf(shapes)} onRemoveCrop={() => removeAt(cropIndex(hist.now))}
        busy={busy} error={error} onCancel={close} keeps={keeps} copied={copied} onCopy={copy} onDownload={download}
        onSend={onSend && (() => void send(onSend))} sendLabel={draw?.sendLabel}
      />
      <div onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)} style={{ cursor }} className="relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-auto p-6">
        <canvas ref={canvas} width={bounds.w} height={bounds.h} aria-label={SAY().picture} onDoubleClick={editText} className="max-h-full max-w-full touch-none bg-white object-contain" />
        {typing && box && (
          <input
            autoFocus
            aria-label={SAY().text}
            value={typing.value}
            onChange={(e) => setTyping({ ...typing, value: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitText(); } }}
            onBlur={commitText}
            style={{ position: "fixed", left: box.left + (typing.at.x / bounds.w) * box.width, top: box.top + (typing.at.y / bounds.h) * box.height, color: typing.color, fontSize: Math.max(16, (fontFor(bounds.w, bounds.h, typing.size) * box.width) / bounds.w) }}
            className="min-w-32 rounded border border-white/60 bg-black/50 px-1 font-semibold outline-hidden"
          />
        )}
      </div>
    </div>
  );
}
