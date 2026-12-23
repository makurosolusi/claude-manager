// Pure geometry for editing screenshot marks: handles, hit test, move, resize, clamping. Image pixels; no DOM.

import { MIN_DRAG, type Pt, type Rect, type Shape } from "@/lib/screenshot.annotate.ts";

export type Bounds = { w: number; h: number };
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "from" | "to";
/** Width and height a text takes on the image; measured by the caller. */
export type TextSize = (text: string) => Bounds;
type TextShape = Extract<Shape, { kind: "text" }>;

/** Smallest crop side, in image pixels. */
export const MIN_CROP = 16;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** How far a numbered dot reaches from its middle, for a text line `lineHeight` high. */
export const dotRadius = (lineHeight: number): number => lineHeight * 0.75;

export function boundsOf(s: Shape, textSize: TextSize): Rect {
  if (s.kind === "text") return { ...s.at, ...textSize((s as TextShape).text) };
  if (s.kind === "number") { const r = dotRadius(textSize("0").h); return { x: s.at.x - r, y: s.at.y - r, w: 2 * r, h: 2 * r }; }
  if (s.kind !== "arrow" && s.kind !== "pen") return s.rect;
  const pts = s.kind === "arrow" ? [s.from, s.to] : s.points;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Resize points of a shape; pen lines, text and numbers only move. */
export function handlesOf(s: Shape): { id: Handle; at: Pt }[] {
  if (s.kind === "arrow") return [{ id: "from", at: s.from }, { id: "to", at: s.to }];
  if (s.kind === "pen" || s.kind === "text" || s.kind === "number") return [];
  const { x, y, w, h } = s.rect;
  const at = (id: Handle, px: number, py: number) => ({ id, at: { x: px, y: py } });
  return [at("nw", x, y), at("n", x + w / 2, y), at("ne", x + w, y), at("e", x + w, y + h / 2), at("se", x + w, y + h), at("s", x + w / 2, y + h), at("sw", x, y + h), at("w", x, y + h / 2)];
}

/** The nearest handle within `radius`. Inside a small frame the middle stays free for moving. */
export function hitHandle(s: Shape, p: Pt, radius: number): Handle | null {
  let best: Handle | null = null, dist = radius;
  for (const h of handlesOf(s)) {
    const d = Math.hypot(p.x - h.at.x, p.y - h.at.y);
    if (d <= dist) { best = h.id; dist = d; }
  }
  if (best && "rect" in s && inRect(s.rect, p) && Math.hypot(p.x - (s.rect.x + s.rect.w / 2), p.y - (s.rect.y + s.rect.h / 2)) < dist) return null;
  return best;
}

export const inRect = (r: Rect, p: Pt, pad = 0): boolean => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;

function nearSegment(p: Pt, a: Pt, b: Pt, tol: number): boolean {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len, 0, 1);
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= tol;
}

/** On the line of the ellipse in `r`: between one `tol` larger and one `tol` smaller. */
function onEllipse(r: Rect, p: Pt, tol: number): boolean {
  const inside = (grow: number) => { const a = r.w / 2 + grow, b = r.h / 2 + grow; return a > 0 && b > 0 && ((p.x - r.x - r.w / 2) / a) ** 2 + ((p.y - r.y - r.h / 2) / b) ** 2 <= 1; };
  return inside(tol) && !inside(-tol);
}

/** On the ink (or the filled area of a text, number or blur). */
function onMark(s: Shape, p: Pt, tol: number, textSize: TextSize): boolean {
  if (s.kind === "crop") return false;
  if (s.kind === "arrow") return nearSegment(p, s.from, s.to, tol);
  if (s.kind === "pen") return s.points.some((a, i) => nearSegment(p, a, s.points[i + 1] ?? a, tol));
  if (s.kind === "circle") return onEllipse(s.rect, p, tol);
  if (s.kind === "box") return inRect(s.rect, p, tol) && !(p.x > s.rect.x + tol && p.x < s.rect.x + s.rect.w - tol && p.y > s.rect.y + tol && p.y < s.rect.y + s.rect.h - tol);
  return inRect(boundsOf(s, textSize), p);
}

/** Index of the mark under `p`, top first; the empty inside of a box or circle only counts when no ink is hit. Crop is not a mark. */
export function hitTest(shapes: readonly Shape[], p: Pt, tol: number, textSize: TextSize): number | null {
  let i = shapes.findLastIndex((s) => onMark(s, p, tol, textSize));
  if (i < 0) i = shapes.findLastIndex((s) => (s.kind === "box" || s.kind === "circle") && inRect(s.rect, p));
  return i < 0 ? null : i;
}

/** Moves a shape as one piece, kept inside the image. */
export function moveShape(s: Shape, dx: number, dy: number, bounds: Bounds, textSize: TextSize): Shape {
  const b = boundsOf(s, textSize);
  // A mark larger than the image (a long text) has its limits the other way round.
  const limit = (d: number, a: number, z: number) => clamp(d, Math.min(a, z), Math.max(a, z));
  const mx = limit(dx, -b.x, bounds.w - b.x - b.w), my = limit(dy, -b.y, bounds.h - b.y - b.h);
  const go = (p: Pt): Pt => ({ x: p.x + mx, y: p.y + my });
  if (s.kind === "arrow") return { ...s, from: go(s.from), to: go(s.to) };
  if (s.kind === "pen") return { ...s, points: s.points.map(go) };
  if (s.kind === "text" || s.kind === "number") return { ...s, at: go(s.at) };
  return { ...s, rect: { ...s.rect, x: s.rect.x + mx, y: s.rect.y + my } };
}

/** One axis of a free resize: from the fixed edge to the pointer, at least `min`, turned back when it would leave the image. */
function span(anchor: number, to: number, fallback: 1 | -1, min: number, max: number): [number, number] {
  let dir = Math.sign(to - anchor) || fallback;
  const size = Math.max(min, Math.abs(to - anchor));
  if ((dir > 0 ? max - anchor : anchor) < min) dir = -dir;
  return [clamp(dir > 0 ? anchor : anchor - size, 0, max), Math.min(size, dir > 0 ? max - anchor : anchor)];
}

/** Drags one handle of a rect to `to`; it may pass the opposite side. `ratio` is width / height. */
export function resizeRect(r: Rect, handle: Handle, to: Pt, bounds: Bounds, { ratio = null, min = MIN_DRAG }: { ratio?: number | null; min?: number } = {}): Rect {
  const p = { x: clamp(to.x, 0, bounds.w), y: clamp(to.y, 0, bounds.h) };
  const west = handle.includes("w"), east = handle.includes("e"), north = handle.startsWith("n"), south = handle.startsWith("s");
  const ax = west ? r.x + r.w : r.x, ay = north ? r.y + r.h : r.y;
  if (!ratio) {
    const [x, w] = west || east ? span(ax, p.x, west ? -1 : 1, min, bounds.w) : [r.x, r.w];
    const [y, h] = north || south ? span(ay, p.y, north ? -1 : 1, min, bounds.h) : [r.y, r.h];
    return { x, y, w, h };
  }
  const least = Math.max(min, min * ratio);
  const sideX = !north && !south, sideY = !west && !east;
  let dirX = Math.sign(p.x - ax) || (west ? -1 : 1), dirY = Math.sign(p.y - ay) || (north ? -1 : 1);
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  // A side handle grows the other side around the centre; a corner grows both from the opposite corner.
  if (!sideY && (dirX > 0 ? bounds.w - ax : ax) < least) dirX = -dirX;
  if (!sideX && (dirY > 0 ? bounds.h - ay : ay) < least / ratio) dirY = -dirY;
  const roomW = sideY ? 2 * Math.min(cx, bounds.w - cx) : dirX > 0 ? bounds.w - ax : ax;
  const roomH = sideX ? 2 * Math.min(cy, bounds.h - cy) : dirY > 0 ? bounds.h - ay : ay;
  const wanted = sideX ? Math.abs(p.x - ax) : sideY ? Math.abs(p.y - ay) * ratio : Math.max(Math.abs(p.x - ax), Math.abs(p.y - ay) * ratio);
  const w = Math.round(Math.min(Math.max(wanted, least), roomW, roomH * ratio)), h = Math.round(w / ratio);
  return {
    x: Math.round(sideY ? cx - w / 2 : dirX > 0 ? ax : ax - w),
    y: Math.round(sideX ? cy - h / 2 : dirY > 0 ? ay : ay - h),
    w, h,
  };
}

/** The largest rect of `ratio` that fits inside `r`, around the same centre. */
export function fitRatio(r: Rect, ratio: number, bounds: Bounds): Rect {
  const w = Math.round(Math.min(Math.max(MIN_CROP, MIN_CROP * ratio, Math.min(r.w, r.h * ratio)), bounds.w, bounds.h * ratio));
  const h = Math.round(w / ratio);
  return { x: clamp(Math.round(r.x + (r.w - w) / 2), 0, bounds.w - w), y: clamp(Math.round(r.y + (r.h - h) / 2), 0, bounds.h - h), w, h };
}

/** Drags a handle of a box, circle, blur, crop or arrow. */
export function resizeShape(s: Shape, handle: Handle, to: Pt, bounds: Bounds, ratio: number | null): Shape {
  if (s.kind === "arrow") return { ...s, [handle]: { x: clamp(to.x, 0, bounds.w), y: clamp(to.y, 0, bounds.h) } };
  if (s.kind === "pen" || s.kind === "text" || s.kind === "number") return s;
  const crop = s.kind === "crop";
  return { ...s, rect: resizeRect(s.rect, handle, to, bounds, { ratio: crop ? ratio : null, min: crop ? MIN_CROP : MIN_DRAG }) };
}

/** Whole pixels covering every pixel the rect touches: a canvas would truncate fractions and leave a readable edge. */
export function pixelRect(r: Rect, bounds: Bounds): Rect {
  const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
  return { x, y, w: Math.max(0, Math.min(bounds.w, Math.ceil(r.x + r.w)) - x), h: Math.max(0, Math.min(bounds.h, Math.ceil(r.y + r.h)) - y) };
}

const CURSORS: Record<Handle, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", from: "grab", to: "grab" };
export const cursorFor = (h: Handle): string => CURSORS[h];
