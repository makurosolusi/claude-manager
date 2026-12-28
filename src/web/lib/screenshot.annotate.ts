// Pure model for the screenshot annotator: shapes, geometry, undo/redo and downscale math. No DOM here.

export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Tool = "select" | "box" | "circle" | "arrow" | "pen" | "text" | "number" | "crop" | "blur";
/** Presets for the colour pick (red first: the usual "look here"). */
export const COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#111827", "#ffffff"] as const;

export type MarkSize = "s" | "m" | "l";
/** What a size multiplies the stroke, arrow head, text and number dot by. */
export const SIZES: Record<MarkSize, number> = { s: 1, m: 1.6, l: 2.8 };
/** A mark without a size is drawn as small. */
export const factorOf = (size?: MarkSize): number => SIZES[size ?? "s"];

type Ink = { color: string; size?: MarkSize };

export type Shape =
  | (Ink & { kind: "box"; rect: Rect })
  | (Ink & { kind: "circle"; rect: Rect })
  /** A numbered dot, its middle at `at`. */
  | (Ink & { kind: "number"; at: Pt; n: number })
  | (Ink & { kind: "arrow"; from: Pt; to: Pt })
  | (Ink & { kind: "pen"; points: Pt[] })
  | (Ink & { kind: "text"; at: Pt; text: string })
  | { kind: "crop"; rect: Rect }
  | { kind: "blur"; rect: Rect };

/** Smallest drag, in image pixels, that counts as a shape rather than a click. */
export const MIN_DRAG = 4;
/** Longest side we ever keep, so a 5K screen does not become a 40 MB canvas. */
export const MAX_SIDE = 4096;

/** Rect between two corners with positive size, clamped to the image. */
export function rectBetween(a: Pt, b: Pt, bounds: { w: number; h: number }): Rect {
  const x1 = Math.max(0, Math.min(a.x, b.x)), y1 = Math.max(0, Math.min(a.y, b.y));
  const x2 = Math.min(bounds.w, Math.max(a.x, b.x)), y2 = Math.min(bounds.h, Math.max(a.y, b.y));
  return { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) };
}

/** The two barbs of an arrow head at `to`, `len` long, 28 degrees either side of the shaft. */
export function arrowHead(from: Pt, to: Pt, len: number): [Pt, Pt] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = (28 * Math.PI) / 180;
  const barb = (s: number): Pt => ({ x: to.x - len * Math.cos(angle + s), y: to.y - len * Math.sin(angle + s) });
  return [barb(spread), barb(-spread)];
}

/** Builds the shape a finished drag makes, or null when it is too small to mean anything. */
export function shapeFromDrag(tool: Exclude<Tool, "select" | "pen" | "text" | "number">, color: string, from: Pt, to: Pt, bounds: { w: number; h: number }, size?: MarkSize): Shape | null {
  if (tool === "arrow") return Math.hypot(to.x - from.x, to.y - from.y) < MIN_DRAG ? null : { kind: "arrow", color, size, from, to };
  const rect = rectBetween(from, to, bounds);
  if (rect.w < MIN_DRAG || rect.h < MIN_DRAG) return null;
  return tool === "box" || tool === "circle" ? { kind: tool, color, size, rect } : { kind: tool, rect };
}

/** The number the next dot gets: one more than the highest there. */
export const nextNumber = (shapes: readonly Shape[]): number => Math.max(0, ...shapes.map((s) => (s.kind === "number" ? s.n : 0))) + 1;

export const cropIndex = (shapes: readonly Shape[]): number => shapes.findLastIndex((s) => s.kind === "crop");

/** The last crop wins; null when the shot is not cropped. */
export function cropOf(shapes: readonly Shape[]): Rect | null {
  const s = shapes[cropIndex(shapes)];
  return s?.kind === "crop" ? s.rect : null;
}

/** Appends a shape; a crop replaces the old one, so there is only ever one. */
export const addShape = (shapes: readonly Shape[], s: Shape): Shape[] => [...(s.kind === "crop" ? shapes.filter((o) => o.kind !== "crop") : shapes), s];
/** Swaps the shape at `i`; null removes it. */
export const replaceAt = (shapes: readonly Shape[], i: number, s: Shape | null): Shape[] => shapes.flatMap((o, n) => (n !== i ? [o] : s ? [s] : []));

/** Stroke width that stays readable on a big screenshot shown small. */
export const strokeFor = (w: number, h: number) => Math.max(3, Math.round(Math.max(w, h) / 300));

export type History = { past: Shape[][]; now: Shape[]; future: Shape[][] };
export const emptyHistory = (): History => ({ past: [], now: [], future: [] });
/** One finished change is one undo step; no change, no step. `merge` folds it into the last step (a held key). */
export const commit = (h: History, now: Shape[], merge = false): History =>
  JSON.stringify(now) === JSON.stringify(h.now) ? h : { past: merge ? h.past : [...h.past, h.now], now, future: [] };
export const pushShape = (h: History, s: Shape): History => commit(h, addShape(h.now, s));
export const undo = (h: History): History => (h.past.length === 0 ? h : { past: h.past.slice(0, -1), now: h.past[h.past.length - 1]!, future: [h.now, ...h.future] });
export const redo = (h: History): History => (h.future.length === 0 ? h : { past: [...h.past, h.now], now: h.future[0]!, future: h.future.slice(1) });

/** Size after scaling so the longest side is at most `maxSide`; never upscales. */
export function fitSize(w: number, h: number, maxSide = MAX_SIDE): { w: number; h: number } {
  const k = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Linear scale for the next try when an encoded image is over the limit (area is roughly proportional to bytes; 10% margin). */
export const shrinkFactor = (bytes: number, maxBytes: number): number => (bytes <= maxBytes ? 1 : Math.min(0.9, Math.sqrt(maxBytes / bytes) * 0.9));
