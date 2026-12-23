import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/cn.ts";

/** Width of the fade at a scrolled edge. */
const FADE_PX = 24;
/** Scroll position (px) below which an edge counts as reached; absorbs sub-pixel rounding. */
const EDGE_SLACK = 1;

/** The scroll box numbers `fadeEdges` needs: position, content size and visible size along the axis. */
export interface ScrollMetrics { pos: number; size: number; view: number }

/** Which edges have more to scroll toward: `start` (before the view) and `end` (after it). Nothing when the content fits. */
export function fadeEdges({ pos, size, view }: ScrollMetrics): { start: boolean; end: boolean } {
  return { start: pos > EDGE_SLACK, end: pos + view < size - EDGE_SLACK };
}

/** Inline mask that fades the edges in `edges` out; undefined when none, so a short row is not masked at all. */
export function fadeMask(axis: "x" | "y", edges: { start: boolean; end: boolean }): CSSProperties | undefined {
  if (!edges.start && !edges.end) return undefined;
  const a = edges.start ? "transparent 0" : "#000 0";
  const b = edges.end ? "transparent 100%" : "#000 100%";
  const mask = `linear-gradient(${axis === "x" ? "to right" : "to bottom"}, ${a}, #000 ${FADE_PX}px, #000 calc(100% - ${FADE_PX}px), ${b})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}

/** Props of ScrollFade. */
export interface ScrollFadeProps {
  axis?: "x" | "y";
  className?: string;
  children: ReactNode;
  /** CSS selector of the child to keep in view (the active tab); scrolled to when `keepKey` changes and on mount. */
  keep?: string;
  keepKey?: string;
}

/**
 * A scroll box that fades an edge only when there is more to scroll that way, so cut-off chips and tabs show they continue.
 * The fade is a mask on the box itself (no colour to match); a row that fits is not masked.
 */
export function ScrollFade({ axis = "x", className, children, keep, keepKey }: ScrollFadeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const next = axis === "x"
      ? fadeEdges({ pos: el.scrollLeft, size: el.scrollWidth, view: el.clientWidth })
      : fadeEdges({ pos: el.scrollTop, size: el.scrollHeight, view: el.clientHeight });
    setEdges((prev) => (prev.start === next.start && prev.end === next.end ? prev : next));
  }, [axis]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.addEventListener("scroll", measure, { passive: true });
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    // The observer tells once by itself, after the layout and before the paint. Asking here would lay the page out anew for each table of a long chat.
    if (!watch) measure();
    watch?.observe(el);
    if (el.firstElementChild) watch?.observe(el.firstElementChild);
    return () => { el.removeEventListener("scroll", measure); watch?.disconnect(); };
  }, [measure]);

  useEffect(() => {
    if (!keep) return;
    ref.current?.querySelector(keep)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [keep, keepKey]);

  return (
    <div ref={ref} style={fadeMask(axis, edges)} className={cn("min-w-0", axis === "x" ? "overflow-x-auto overflow-y-hidden" : "overflow-y-auto overflow-x-hidden", "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden", className)}>
      {children}
    </div>
  );
}
