/** The image viewer's zoom rules, without the DOM. */
export const ZOOM = { min: 1, max: 8, step: 1.5, double: 2 } as const;
/** A full-width step smaller than this is not worth taking; `double` is used instead. */
const WORTH_READING = 1.2;
/** A trackpad pinch (ctrl + wheel) zooms by this much per wheel unit. */
const PINCH_PER_UNIT = 0.01;
/** The wheel turn that counts as one whole zoom step (a mouse notch). */
const NOTCH = 100;

export interface Size { w: number; h: number }
export interface Point { x: number; y: number }
/** Zoom over the fitted picture, and the shift of its centre from the box centre in pixels. */
export interface View { zoom: number; x: number; y: number }

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Keeps the zoom in range and the shift such that a picture edge never leaves the box edge inwards; `pic` is its fitted size. */
export function settle(v: View, pic: Size, box: Size): View {
  const zoom = clamp(v.zoom, ZOOM.min, ZOOM.max);
  const axis = (at: number, side: number, room: number) => { const lim = Math.max(0, (side * zoom - room) / 2); return clamp(at, -lim, lim) || 0; };
  return { zoom, x: axis(v.x, pic.w, box.w), y: axis(v.y, pic.h, box.h) };
}

/** Zooms to `to` keeping the point (px, py), measured from the box centre, where it is. */
export function zoomAbout(v: View, to: number, px: number, py: number, pic: Size, box: Size): View {
  const zoom = clamp(to, ZOOM.min, ZOOM.max);
  const r = zoom / v.zoom;
  return settle({ zoom, x: px - (px - v.x) * r, y: py - (py - v.y) * r }, pic, box);
}

/** The zoom at which the picture fills the box's width, or its real size if that comes first: what makes a tall picture readable. */
export const readZoom = (natural: Size, pic: Size, box: Size): number => (pic.w > 0 ? clamp(Math.min(box.w, natural.w) / pic.w, ZOOM.min, ZOOM.max) : 1);

/** Where a double click or double tap goes from the fitted picture. */
export const doubleZoom = (read: number): number => (read > WORTH_READING ? read : ZOOM.double);

/** The factor of one wheel event: a mouse notch is one step, smaller turns are smaller; `pinched` is the trackpad's ctrl + wheel. */
export const wheelFactor = (deltaY: number, pinched: boolean): number =>
  pinched ? Math.exp(-clamp(deltaY, -NOTCH / 2, NOTCH / 2) * PINCH_PER_UNIT) : ZOOM.step ** (-clamp(deltaY, -NOTCH, NOTCH) / NOTCH);

/** Fingers (or the mouse button) that moved from `before` to `after`: two zoom about their middle and move with it, one moves a zoomed picture. */
export function pinch(v: View, before: readonly Point[], after: readonly Point[], centre: Point, pic: Size, box: Size): View {
  const middle = (p: readonly Point[]): Point => (p.length > 1 ? { x: (p[0]!.x + p[1]!.x) / 2, y: (p[0]!.y + p[1]!.y) / 2 } : p[0]!);
  const spread = (p: readonly Point[]): number => (p.length > 1 ? Math.hypot(p[0]!.x - p[1]!.x, p[0]!.y - p[1]!.y) : 0);
  const m0 = middle(before);
  const m1 = middle(after);
  const d0 = spread(before);
  const zoomed = d0 > 0 ? zoomAbout(v, v.zoom * (spread(after) / d0), m0.x - centre.x, m0.y - centre.y, pic, box) : v;
  return settle({ zoom: zoomed.zoom, x: zoomed.x + m1.x - m0.x, y: zoomed.y + m1.y - m0.y }, pic, box);
}
