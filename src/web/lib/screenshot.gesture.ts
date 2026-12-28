// What a pointer press starts in the screenshot editor, and the shapes it shows while dragging. Pure.

import { addShape, cropIndex, replaceAt, shapeFromDrag, type MarkSize, type Pt, type Shape, type Tool } from "@/lib/screenshot.annotate.ts";
import { hitHandle, hitTest, inRect, MIN_CROP, moveShape, resizeRect, resizeShape, type Bounds, type Handle, type TextSize } from "@/lib/screenshot.geometry.ts";

/** The selected mark's index, or "crop" (which survives undo, redo and replacing the crop). */
export type Selection = number | "crop" | null;

type Mode =
  | { type: "draw"; tool: Exclude<Tool, "select" | "text" | "number">; color: string; size?: MarkSize; points: Pt[] }
  | { type: "move"; index: number }
  | { type: "resize"; index: number; handle: Handle };

export type Drag = { id: number; from: Pt; to: Pt; base: Shape[]; moved: boolean; shift: boolean; textSize: TextSize; mode: Mode };

export const selectedIndex = (shapes: readonly Shape[], sel: Selection): number | null => {
  const i = sel === "crop" ? cropIndex(shapes) : sel;
  return i !== null && i >= 0 && i < shapes.length ? i : null;
};

type Press = { shapes: Shape[]; tool: Exclude<Tool, "text" | "number">; sel: Selection; color: string; size?: MarkSize; p: Pt; radius: number; textSize: TextSize };

export function press({ shapes, tool, sel, color, size, p, radius, textSize }: Press): { sel: Selection; drag: Omit<Drag, "id"> | null } {
  const start = (next: Selection, mode: Mode) => ({ sel: next, drag: { from: p, to: p, base: shapes, moved: false, shift: false, textSize, mode } });
  if (tool === "crop") {
    const i = cropIndex(shapes), s = shapes[i];
    if (s?.kind === "crop") {
      const handle = hitHandle(s, p, radius);
      if (handle) return start("crop", { type: "resize", index: i, handle });
      if (inRect(s.rect, p)) return start("crop", { type: "move", index: i });
    }
    return start("crop", { type: "draw", tool, color, size, points: [p] });
  }
  if (tool === "select") {
    const current = selectedIndex(shapes, sel);
    const handle = current === null ? null : hitHandle(shapes[current]!, p, radius);
    if (current !== null && handle) return start(current, { type: "resize", index: current, handle });
    const hit = hitTest(shapes, p, radius, textSize);
    return hit === null ? { sel: null, drag: null } : start(hit, { type: "move", index: hit });
  }
  return start(null, { type: "draw", tool, color, size, points: [p] });
}

/** The shapes as the drag shows them now; releasing commits exactly these. */
export function dragShapes(d: Drag, { bounds, ratio }: { bounds: Bounds; ratio: number | null }): Shape[] {
  const { mode, from, to, base } = d;
  if (!d.moved) return base;
  if (mode.type === "draw") {
    if (mode.tool === "pen") return addShape(base, { kind: "pen", color: mode.color, size: mode.size, points: mode.points });
    const s = shapeFromDrag(mode.tool, mode.color, from, to, bounds, mode.size);
    if (!s) return base;
    return addShape(base, s.kind === "crop" ? { kind: "crop", rect: resizeRect({ ...from, w: 0, h: 0 }, "se", to, bounds, { ratio, min: MIN_CROP }) } : s);
  }
  const s = base[mode.index]!;
  if (mode.type === "move") return replaceAt(base, mode.index, moveShape(s, to.x - from.x, to.y - from.y, bounds, d.textSize));
  // Shift on a corner keeps the shape the crop already has.
  const keep = d.shift && mode.handle.length === 2 && s.kind === "crop" ? s.rect.w / s.rect.h : ratio;
  return replaceAt(base, mode.index, resizeShape(s, mode.handle, to, bounds, keep));
}
