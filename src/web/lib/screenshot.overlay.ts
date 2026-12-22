// Preview-only drawing over the shots: dimmed outside, crop frame, selection outline and handles. Never exported.

import { cropOf, type Rect, type Shape } from "@/lib/screenshot.annotate.ts";
import { boundsOf, handlesOf, type TextSize } from "@/lib/screenshot.geometry.ts";

/** Handle square side, in screen pixels. */
const HANDLE = 10;

/** A frame visible on light and dark images: white dashes over a solid dark line. */
function frame(ctx: CanvasRenderingContext2D, r: Rect, px: number) {
  ctx.lineWidth = 3 * px;
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(0,0,0,0.75)";
  ctx.strokeRect(r.x, r.y, r.w, r.h);
  ctx.lineWidth = 1.5 * px;
  ctx.setLineDash([6 * px, 4 * px]);
  ctx.strokeStyle = "#ffffff";
  ctx.strokeRect(r.x, r.y, r.w, r.h);
}

/** `px` is image pixels per screen pixel; `selected` gets handles; `drawing` is a blur still being dragged out. */
export function overlay(ctx: CanvasRenderingContext2D, shapes: readonly Shape[], { px, selected, drawing, textSize }: { px: number; selected: Shape | null; drawing: Rect | null; textSize: TextSize }): void {
  const { width: w, height: h } = ctx.canvas;
  const crop = cropOf(shapes);
  ctx.save();
  if (crop) {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.rect(crop.x, crop.y, crop.w, crop.h);
    ctx.fill("evenodd");
    frame(ctx, crop, px);
  }
  if (drawing) frame(ctx, drawing, px);
  if (selected) {
    if (selected.kind !== "crop" && selected.kind !== "arrow") frame(ctx, boundsOf(selected, textSize), px);
    const size = HANDLE * px;
    ctx.setLineDash([]);
    ctx.lineWidth = 1.5 * px;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#111827";
    for (const { at } of handlesOf(selected)) {
      // Kept whole at the image edge.
      const x = Math.min(w - size, Math.max(0, at.x - size / 2)), y = Math.min(h - size, Math.max(0, at.y - size / 2));
      ctx.fillRect(x, y, size, size);
      ctx.strokeRect(x, y, size, size);
    }
  }
  ctx.restore();
}
