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

/**
 * Calls `place` once nothing that holds `trigger` is still moving (a layer growing into place would be measured mid-way), or `gone`
 * when by then the trigger has left the screen. An endless animation is not waited for.
 */
export function placeWhenStill(trigger: Element, animations: readonly Animation[], place: () => void, gone: () => void): void {
  const moving = animations.filter((a) => {
    const effect = a.effect as KeyframeEffect | null;
    return a.playState === "running" && effect?.getComputedTiming().endTime !== Infinity && !!effect?.target?.contains(trigger);
  });
  const settled = () => (trigger.isConnected && trigger.getClientRects().length ? place() : gone());
  if (!moving.length) return settled();
  // A cancelled animation rejects: the trigger stands still then too.
  void Promise.allSettled(moving.map((a) => a.finished)).then(settled);
}

/** Space between the trigger and a top-layer bubble, in px. */
export const TOOLTIP_GAP_PX = 6;

/**
 * Viewport position of a top-layer (`position: fixed`) bubble of `size` beside `trigger`: below/above it right-aligned as before,
 * or to its right centred; flipped to the other side when it would leave the viewport, and kept `edge` px inside it.
 */
export function tooltipAt(trigger: BoxRect, size: { width: number; height: number }, viewport: { width: number; height: number }, side: "top" | "bottom" | "right", edge = TOOLTIP_EDGE_PX): { left: number; top: number } {
  const clamp = (v: number, max: number) => Math.max(edge, Math.min(v, max - edge));
  if (side === "right") {
    const top = (trigger.top + trigger.bottom) / 2 - size.height / 2;
    return { left: trigger.right + TOOLTIP_GAP_PX, top: clamp(top, viewport.height - size.height) };
  }
  const above = trigger.top - TOOLTIP_GAP_PX - size.height;
  const below = trigger.bottom + TOOLTIP_GAP_PX;
  const top = side === "top" ? (above < edge ? below : above) : (below + size.height > viewport.height - edge && above >= edge ? above : below);
  // The start wins when the bubble is wider than the room: it is what gets read.
  return { left: Math.max(edge, Math.min(trigger.right - size.width, viewport.width - edge - size.width)), top };
}
