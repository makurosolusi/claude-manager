export const TOOLTIP_EDGE_PX = 16;
export interface BoxRect { left: number; right: number; top: number; bottom: number }

/** How far to shift a tooltip bubble sideways (`dx`) and whether to put it on the other side (`flip`) so it keeps `edge` px inside the viewport. The rect is the bubble's natural, unshifted box. */
export function placeTooltip(rect: BoxRect, viewport: { width: number; height: number }, side: "top" | "bottom" | "right", edge = TOOLTIP_EDGE_PX): { dx: number; flip: boolean } {
  let dx = 0;
  if (rect.right > viewport.width - edge) dx = viewport.width - edge - rect.right;
  // The left edge wins when the bubble is wider than the room: its start is what gets read.
  if (rect.left + dx < edge) dx = edge - rect.left;
  const flip = side === "top" ? rect.top < edge : side === "bottom" ? rect.bottom > viewport.height - edge : false;
  return { dx, flip };
}
