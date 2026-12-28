// Draws the annotated screenshot on a canvas and encodes it as a PNG that fits the attachment limit.

import { arrowHead, cropOf, factorOf, fitSize, MAX_SIDE, shrinkFactor, strokeFor, type MarkSize, type Pt, type Rect, type Shape } from "@/lib/screenshot.annotate.ts";
import { pixelate } from "@/lib/screenshot.pixelate.ts";
import { dotRadius, pixelRect, type TextSize } from "@/lib/screenshot.geometry.ts";

export type Source = CanvasImageSource & { width: number; height: number };

const MAX_SHRINKS = 6;

/** Text size that scales with the image like the stroke does. */
export const fontFor = (w: number, h: number, size?: MarkSize) => strokeFor(w, h) * 6 * factorOf(size);
const LINE_HEIGHT = 1.2;
const fontCss =(size: number) => `600 ${size}px system-ui, sans-serif`;

/** The room a text mark takes, measured with the font it is drawn in. */
export const textSizeFor = (ctx: CanvasRenderingContext2D | null | undefined): TextSize => (text, size) => {
  if (!ctx) return { w: 0, h: 0 };
  const font = fontFor(ctx.canvas.width, ctx.canvas.height, size);
  ctx.save();
  ctx.font = fontCss(font);
  const w = ctx.measureText(text).width;
  ctx.restore();
  return { w, h: font * LINE_HEIGHT };
};

function path(ctx: CanvasRenderingContext2D, pts: Pt[]) {
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.stroke();
}

/** Paints the image, then every shape in order (blur reads what is already painted). Crop is not painted: it is applied on export. */
export function paint(ctx: CanvasRenderingContext2D, src: Source, shapes: readonly Shape[]): void {
  const { width: w, height: h } = ctx.canvas;
  const lw = strokeFor(w, h);
  ctx.drawImage(src, 0, 0, w, h);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of shapes) {
    if (s.kind === "crop") continue;
    if (s.kind === "blur") {
      const r = pixelRect(s.rect, { w, h });
      if (r.w < 1 || r.h < 1) continue;
      const img = ctx.getImageData(r.x, r.y, r.w, r.h);
      pixelate(img, { x: 0, y: 0, w: r.w, h: r.h });
      ctx.putImageData(img, r.x, r.y);
      continue;
    }
    ctx.strokeStyle = ctx.fillStyle = s.color;
    ctx.lineWidth = lw * factorOf(s.size);
    const font = fontFor(w, h, s.size);
    if (s.kind === "box") ctx.strokeRect(s.rect.x, s.rect.y, s.rect.w, s.rect.h);
    else if (s.kind === "circle") { ctx.beginPath(); ctx.ellipse(s.rect.x + s.rect.w / 2, s.rect.y + s.rect.h / 2, s.rect.w / 2, s.rect.h / 2, 0, 0, 2 * Math.PI); ctx.stroke(); }
    else if (s.kind === "number") {
      ctx.beginPath();
      ctx.arc(s.at.x, s.at.y, dotRadius(font * LINE_HEIGHT), 0, 2 * Math.PI);
      ctx.fill();
      ctx.save();
      ctx.fillStyle = s.color === "#ffffff" ? "#111827" : "#ffffff";
      ctx.font = fontCss(font);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(s.n), s.at.x, s.at.y);
      ctx.restore();
    } else if (s.kind === "pen") path(ctx, s.points);
    else if (s.kind === "arrow") { path(ctx, [s.from, s.to]); const [a, b] = arrowHead(s.from, s.to, ctx.lineWidth * 5); path(ctx, [a, s.to, b]); }
    else { ctx.font = fontCss(font); ctx.textBaseline = "top"; ctx.fillText(s.text, s.at.x, s.at.y); }
  }
}

const toBlob = (c: HTMLCanvasElement) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("PNG encoding failed"))), "image/png"));

/** Annotated, cropped PNG, its long side at most `maxSide`; scaled down in steps until it is at most `maxBytes`. */
export async function exportPng(src: Source, shapes: readonly Shape[], maxBytes: number, maxSide = MAX_SIDE): Promise<Blob> {
  const full = document.createElement("canvas");
  full.width = src.width; full.height = src.height;
  const fctx = full.getContext("2d");
  if (!fctx) throw new Error("Canvas is not available");
  paint(fctx, src, shapes);
  const crop: Rect = cropOf(shapes) ?? { x: 0, y: 0, w: src.width, h: src.height };
  let { w, h } = fitSize(crop.w, crop.h, maxSide);
  for (let i = 0; ; i++) {
    const out = document.createElement("canvas");
    out.width = w; out.height = h;
    out.getContext("2d")?.drawImage(full, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h);
    const blob = await toBlob(out);
    const k = shrinkFactor(blob.size, maxBytes);
    if (k === 1 || i >= MAX_SHRINKS) { if (k !== 1) throw new Error(`Screenshot is still over the size limit after ${MAX_SHRINKS} downscales`); return blob; }
    w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
  }
}
