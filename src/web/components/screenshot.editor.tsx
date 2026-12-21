import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { ArrowUpRight, Crop, EyeOff, Pencil, Redo2, Square, Type, Undo2 } from "lucide-react";
import { COLORS, emptyHistory, pushShape, redo, shapeFromDrag, strokeFor, undo, type Pt, type Shape, type Tool } from "@/lib/screenshot.annotate.ts";
import { exportPng, paint, type Source } from "@/lib/screenshot.render.ts";
import { IMAGE_MAX_BYTES } from "@/lib/workspace.attach.ts";
import { Z } from "@/lib/layers.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";

const TOOL_UI: { tool: Tool; label: string; Icon: typeof Square }[] = [
  { tool: "box", label: "Box", Icon: Square }, { tool: "arrow", label: "Arrow", Icon: ArrowUpRight }, { tool: "pen", label: "Pen", Icon: Pencil },
  { tool: "text", label: "Text", Icon: Type }, { tool: "crop", label: "Crop", Icon: Crop }, { tool: "blur", label: "Blur (hide secrets)", Icon: EyeOff },
];
const BTN = "inline-flex size-9 items-center justify-center rounded-md outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-40 max-sm:size-11";
/** The toolbar: an opaque card surface with theme text (a translucent bar over the dark backdrop was hard to read). */
export const TOOLBAR = "flex flex-wrap items-center gap-1 border-b border-border bg-card px-3 py-2 text-card-foreground";
const PRESSED = `${SELECTED_FILL} hover:bg-tone-info-bg`;

/** Preview-only marks: the dashed crop frame and the blur outline (never exported). */
function overlay(ctx: CanvasRenderingContext2D, shapes: readonly Shape[], live: Shape | null) {
  const lw = strokeFor(ctx.canvas.width, ctx.canvas.height);
  ctx.save();
  ctx.setLineDash([lw * 3, lw * 2]);
  ctx.lineWidth = Math.max(2, lw / 2);
  ctx.strokeStyle = "#ffffff";
  for (const s of [...shapes, ...(live ? [live] : [])]) if (s.kind === "crop") ctx.strokeRect(s.rect.x, s.rect.y, s.rect.w, s.rect.h);
  if (live?.kind === "blur") ctx.strokeRect(live.rect.x, live.rect.y, live.rect.w, live.rect.h);
  ctx.restore();
}

type Props = { source: Source; onCancel: () => void; onSend: (png: Blob) => void };

/** Full-screen annotation editor: draw on a screenshot, then Send gives back a PNG within the chat image limit. */
export function ScreenshotEditor({ source, onCancel, onSend }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [tool, setTool] = useState<Tool>("box");
  const [color, setColor] = useState<string>(COLORS[0]);
  const [hist, setHist] = useState(emptyHistory);
  const [drag, setDrag] = useState<{ from: Pt; to: Pt; points: Pt[] } | null>(null);
  const [typing, setTyping] = useState<{ at: Pt; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bounds = useMemo(() => ({ w: source.width, h: source.height }), [source]);

  const live: Shape | null = useMemo(() => {
    if (!drag) return null;
    if (tool === "pen") return { kind: "pen", color, points: drag.points };
    return tool === "text" ? null : shapeFromDrag(tool, color, drag.from, drag.to, bounds);
  }, [drag, tool, color, bounds]);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const shapes = live ? [...hist.now, live] : hist.now;
    paint(ctx, source, shapes);
    overlay(ctx, hist.now, live);
  }, [source, hist.now, live]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); if (typing) setTyping(null); else onCancel(); return; }
      if (typing || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      e.preventDefault();
      setHist((h) => (e.shiftKey ? redo(h) : undo(h)));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [typing, onCancel]);

  const at = (e: RPointerEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * bounds.w, y: ((e.clientY - r.top) / r.height) * bounds.h };
  };
  const down = (e: RPointerEvent) => {
    if (busy) return;
    if (tool === "text") { setTyping({ at: at(e), value: "" }); return; }
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = at(e);
    setDrag({ from: p, to: p, points: [p] });
  };
  const move = (e: RPointerEvent) => { if (drag) { const p = at(e); setDrag({ ...drag, to: p, points: tool === "pen" ? [...drag.points, p] : drag.points }); } };
  const up = () => {
    if (live) setHist((h) => pushShape(h, live));
    setDrag(null);
  };
  const commitText = () => {
    if (typing && typing.value.trim()) setHist((h) => pushShape(h, { kind: "text", color, at: typing.at, text: typing.value }));
    setTyping(null);
  };
  const send = async () => {
    setBusy(true);
    setError(null);
    try { onSend(await exportPng(source, hist.now, IMAGE_MAX_BYTES)); } catch (e) { setError(`Could not prepare the screenshot: ${(e as Error).message}`); setBusy(false); }
  };
  const box = canvas.current?.getBoundingClientRect();

  return (
    <div role="dialog" aria-modal="true" aria-label="Annotate screenshot" className={`fixed inset-0 ${Z.toast} flex flex-col bg-black/90 text-white`}>
      <div data-screenshot-toolbar="" className={TOOLBAR}>
        {TOOL_UI.map(({ tool: t, label, Icon }) => (
          <button key={t} type="button" aria-label={label} title={label} aria-pressed={tool === t} onClick={() => setTool(t)} className={`${BTN} ${tool === t ? PRESSED : ""}`}><Icon aria-hidden className="size-4" /></button>
        ))}
        <span className="mx-2 h-5 w-px bg-border" aria-hidden />
        {COLORS.map((c) => (
          <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={color === c} onClick={() => setColor(c)} className={`${BTN} ${color === c ? PRESSED : ""}`}><span className="size-4 rounded-full border border-border" style={{ background: c }} /></button>
        ))}
        <span className="mx-2 h-5 w-px bg-border" aria-hidden />
        <button type="button" aria-label="Undo" title="Undo" disabled={hist.past.length === 0} onClick={() => setHist(undo)} className={BTN}><Undo2 aria-hidden className="size-4" /></button>
        <button type="button" aria-label="Redo" title="Redo" disabled={hist.future.length === 0} onClick={() => setHist(redo)} className={BTN}><Redo2 aria-hidden className="size-4" /></button>
        <span className="ml-auto flex items-center gap-2">
          {error && <span role="alert" className="text-xs text-tone-danger-fg">{error}</span>}
          <button type="button" onClick={onCancel} className="min-h-9 rounded-md px-3 text-sm hover:bg-surface-hover max-sm:min-h-11">Cancel</button>
          <button type="button" disabled={busy} onClick={() => void send()} className="min-h-9 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 max-sm:min-h-11">{busy ? "Preparing…" : "Send to chat"}</button>
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-3">
        <canvas ref={canvas} width={bounds.w} height={bounds.h} aria-label="Screenshot" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDrag(null)} className="max-h-full max-w-full cursor-crosshair touch-none bg-white object-contain" />
        {typing && box && (
          <input
            autoFocus
            aria-label="Annotation text"
            value={typing.value}
            onChange={(e) => setTyping({ ...typing, value: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitText(); } }}
            onBlur={commitText}
            style={{ position: "fixed", left: box.left + (typing.at.x / bounds.w) * box.width, top: box.top + (typing.at.y / bounds.h) * box.height, color }}
            className="min-w-32 rounded border border-white/60 bg-black/50 px-1 text-base font-semibold outline-hidden"
          />
        )}
      </div>
    </div>
  );
}
