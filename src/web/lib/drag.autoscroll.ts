import { useEffect, type RefObject } from "react";

/** Height of the band at each edge of a scroller where a drag starts to scroll it. */
export const EDGE_ZONE_PX = 56;
/** Scroll speed (px per frame) with the pointer on the edge itself or beyond it. */
export const MAX_SCROLL_PX = 24;

/**
 * Scroll speed for a pointer at `pos` over the span `start`..`end`: negative near the start, positive near the end, 0 in the
 * middle. It grows linearly with how deep the pointer is in the edge zone and stays at `max` beyond the edge. A span shorter
 * than two zones splits in two halves so the edges never overlap.
 */
export function edgeSpeed(pos: number, start: number, end: number, zone = EDGE_ZONE_PX, max = MAX_SCROLL_PX): number {
  const z = Math.min(zone, Math.max(0, (end - start) / 2));
  if (z <= 0) return 0;
  if (pos < start + z) return -max * Math.min(1, (start + z - pos) / z);
  if (pos > end - z) return max * Math.min(1, (pos - (end - z)) / z);
  return 0;
}

/** Speed for a scroller's visible part: its box clipped to the window, so a list taller than the screen scrolls at the screen edge too. */
export function scrollerSpeed(clientY: number, rect: { top: number; bottom: number }, windowHeight: number): number {
  return edgeSpeed(clientY, Math.max(rect.top, 0), Math.min(rect.bottom, windowHeight));
}

/** The nearest ancestor that scrolls vertically (the thing a drag inside `el` should auto-scroll), if any. */
export function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if (oy === "auto" || oy === "scroll") return p;
  }
  return null;
}

/** While `active`, scrolls the element in `ref` whenever a drag (HTML5 dragover on the page) is near its top or bottom edge. */
export function useDragAutoScroll(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    let y: number | null = null;
    let frame = 0;
    const onOver = (e: DragEvent) => { y = e.clientY; };
    const tick = () => {
      const el = ref.current;
      if (el && y !== null) {
        const speed = scrollerSpeed(y, el.getBoundingClientRect(), window.innerHeight);
        if (speed) el.scrollTop += speed;
      }
      frame = requestAnimationFrame(tick);
    };
    document.addEventListener("dragover", onOver);
    frame = requestAnimationFrame(tick);
    return () => { document.removeEventListener("dragover", onOver); cancelAnimationFrame(frame); };
  }, [ref, active]);
}
