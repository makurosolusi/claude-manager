import { useEffect, type RefObject } from "react";

/** How far the picture can be enlarged. */
export const ZOOM_MAX = 4;
/** Two taps this close in time (and place) fit the picture again. */
export const DOUBLE_TAP_MS = 300;
/** Two taps this close in pixels count as the same place. */
export const TAP_SLOP_PX = 30;
/** A trackpad pinch (ctrl + wheel) zooms by this much per wheel unit. */
const WHEEL_ZOOM = 0.01;

/** How the picture sits in its box: scale, and the shift of its centre from the box centre in pixels. */
export interface ZoomView { scale: number; x: number; y: number }
/** The box the picture sits in: its size, and where its centre is on screen. */
export interface ZoomBox { w: number; h: number; cx: number; cy: number }
export const FIT: ZoomView = { scale: 1, x: 0, y: 0 };

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The shift allowed at `scale`: the picture's edge never leaves the box edge. */
const limit = (scale: number, side: number): number => ((scale - 1) * side) / 2;

/** Keeps the shift inside the box; a picture at scale 1 sits in the middle. */
export function settle(v: ZoomView, box: Pick<ZoomBox, "w" | "h">): ZoomView {
  const scale = clamp(v.scale, 1, ZOOM_MAX);
  if (scale === 1) return FIT;
  return { scale, x: clamp(v.x, -limit(scale, box.w), limit(scale, box.w)), y: clamp(v.y, -limit(scale, box.h), limit(scale, box.h)) };
}

/** Zooms by `factor` so the point (px, py), measured from the box centre, stays under the finger. */
export function zoomAt(v: ZoomView, factor: number, px: number, py: number, box: Pick<ZoomBox, "w" | "h">): ZoomView {
  const scale = clamp(v.scale * factor, 1, ZOOM_MAX);
  const r = scale / v.scale;
  return settle({ scale, x: px - (px - v.x) * r, y: py - (py - v.y) * r }, box);
}

/** Moves a zoomed picture by (dx, dy) pixels. */
export const panBy = (v: ZoomView, dx: number, dy: number, box: Pick<ZoomBox, "w" | "h">): ZoomView => settle({ ...v, x: v.x + dx, y: v.y + dy }, box);

/** The CSS transform of a view. */
export const transformOf = (v: ZoomView): string => (v.scale === 1 ? "" : `translate(${v.x}px, ${v.y}px) scale(${v.scale})`);

/** The gesture rules without the DOM: fingers down, moving and up give the next view. Two fingers zoom and move, one finger moves a zoomed picture, a double tap fits it. */
export class PinchGesture {
  view: ZoomView = FIT;
  private readonly down = new Map<number, { x: number; y: number }>();
  private lastTap: { at: number; x: number; y: number } | null = null;

  press(id: number, x: number, y: number, at: number): void {
    if (this.down.size === 0) {
      const near = this.lastTap && at - this.lastTap.at <= DOUBLE_TAP_MS && Math.hypot(x - this.lastTap.x, y - this.lastTap.y) <= TAP_SLOP_PX;
      this.lastTap = near ? null : { at, x, y };
      if (near) this.view = FIT;
    } else this.lastTap = null;
    this.down.set(id, { x, y });
  }

  move(id: number, x: number, y: number, box: ZoomBox): void {
    const before = this.down.get(id);
    if (!before) return;
    if (this.down.size === 1) {
      this.down.set(id, { x, y });
      if (this.view.scale > 1) this.view = panBy(this.view, x - before.x, y - before.y, box);
      return;
    }
    const [d0, m0] = [this.spread(), this.middle()];
    this.down.set(id, { x, y });
    const [d1, m1] = [this.spread(), this.middle()];
    if (d0 === 0) return;
    this.view = panBy(zoomAt(this.view, d1 / d0, m1.x - box.cx, m1.y - box.cy, box), m1.x - m0.x, m1.y - m0.y, box);
  }

  release(id: number): void { this.down.delete(id); }

  /** A ctrl + wheel turn (the trackpad's pinch). */
  wheel(deltaY: number, x: number, y: number, box: ZoomBox): void {
    this.view = zoomAt(this.view, Math.exp(-deltaY * WHEEL_ZOOM), x - box.cx, y - box.cy, box);
  }

  private spread(): number { const [p, q] = [...this.down.values()]; return Math.hypot(p!.x - q!.x, p!.y - q!.y); }
  private middle(): { x: number; y: number } { const [p, q] = [...this.down.values()]; return { x: (p!.x + q!.x) / 2, y: (p!.y + q!.y) / 2 }; }
}

/**
 * While `on` (watching), two fingers or ctrl + wheel zoom the picture of `target` inside `area`, one finger moves a zoomed picture,
 * and a double tap fits it again. Clicks never reach the page here: there is no input while watching. `resetKey` (the session) starts a fit picture.
 */
export function usePinchZoom(area: RefObject<HTMLElement | null>, target: RefObject<HTMLElement | null>, on: boolean, resetKey: string): void {
  useEffect(() => {
    const a = area.current;
    const t = target.current;
    if (!on || !a || !t) return;
    const g = new PinchGesture();
    const box = (): ZoomBox => { const r = a.getBoundingClientRect(); return { w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; };
    const draw = () => { t.style.transform = transformOf(g.view); };
    const onDown = (e: PointerEvent) => { g.press(e.pointerId, e.clientX, e.clientY, e.timeStamp); draw(); };
    const onMove = (e: PointerEvent) => { g.move(e.pointerId, e.clientX, e.clientY, box()); draw(); };
    const onUp = (e: PointerEvent) => g.release(e.pointerId);
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      g.wheel(e.deltaY, e.clientX, e.clientY, box());
      draw();
    };
    const prev = a.style.touchAction;
    a.style.touchAction = "none";
    a.addEventListener("pointerdown", onDown);
    a.addEventListener("pointermove", onMove);
    a.addEventListener("pointerup", onUp);
    a.addEventListener("pointercancel", onUp);
    a.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      a.removeEventListener("pointerdown", onDown);
      a.removeEventListener("pointermove", onMove);
      a.removeEventListener("pointerup", onUp);
      a.removeEventListener("pointercancel", onUp);
      a.removeEventListener("wheel", onWheel);
      a.style.touchAction = prev;
      t.style.transform = "";
    };
  }, [area, target, on, resetKey]);
}
