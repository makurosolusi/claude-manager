import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { CARD_MIN_PX, cardKeyHeight, clampCardHeight, maxCardHeight, readCardHeights, saveCardHeights, type CardHeights } from "@/lib/dock.card.height.ts";
import { cn } from "@/lib/cn.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { label: (title: string) => `Resize ${title}`, hint: "Drag to change the height, double-click for automatic" },
  { label: (title) => `Ubah tinggi ${title}`, hint: "Seret untuk mengubah tinggi, klik dua kali untuk otomatis" },
);

/** The window height the clamp works against (the dock tests run without a window). */
const viewport = () => (typeof innerHeight === "number" ? innerHeight : Number.MAX_SAFE_INTEGER);

export type SetCardHeight = (px: number | null, persist: boolean) => void;

/** The heights of the dragged cards: kept inside the limits of the window as it is now, saved when `persist`. */
export function useCardHeights() {
  const [saved, setSaved] = useState(readCardHeights);
  const [vh, setVh] = useState(viewport);
  useEffect(() => {
    const look = () => setVh(viewport());
    addEventListener("resize", look);
    return () => removeEventListener("resize", look);
  }, []);
  // Beside the state, so that a drag ended by the column going away still saves: React drops the update of what it unmounts.
  const latest = useRef(saved);
  const change = (edit: (next: CardHeights) => void, persist: boolean) => {
    const next = { ...latest.current };
    edit(next);
    latest.current = next;
    setSaved(next);
    if (persist) saveCardHeights(next);
  };
  const clear = (id: DockCardId) => change((next) => { delete next[id]; }, true);
  return {
    heightOf: (id: DockCardId): number | undefined => (saved[id] === undefined ? undefined : clampCardHeight(saved[id], vh)),
    set: (id: DockCardId, px: number, persist: boolean) => change((next) => { next[id] = clampCardHeight(px, viewport()); }, persist),
    clear,
    clearAll: () => change((next) => { for (const id of Object.keys(next)) delete next[id as DockCardId]; }, true),
    any: Object.keys(saved).length > 0,
  };
}

/** Follows the pointer from `startY` until it is let go; `stop` ends it early. Nothing is reported before the pointer moves. */
function dragHeight(startH: number, startY: number, onHeight: SetCardHeight, done: () => void): () => void {
  let y = startY;
  let moved = false;
  const move = (ev: globalThis.PointerEvent) => {
    if (!moved && ev.clientY === startY) return;
    [y, moved] = [ev.clientY, true];
    onHeight(startH + y - startY, false);
  };
  const stop = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", up);
    removeEventListener("pointercancel", stop);
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
    if (moved) onHeight(startH + y - startY, true);
    done();
  };
  const up = (ev: globalThis.PointerEvent) => { move(ev); stop(); };
  document.body.style.cursor = "row-resize";
  document.body.style.userSelect = "none";
  addEventListener("pointermove", move);
  addEventListener("pointerup", up);
  addEventListener("pointercancel", stop);
  return stop;
}

/**
 * The grip over an open card's bottom edge: pointer drag, ↑ / ↓ in 16 px steps, Home / End for the limits, Enter or double-click for
 * the automatic height. `body` is the element it sizes.
 */
export function CardHeightGrip({ title, body, height, onHeight }: { title: string; body: RefObject<HTMLDivElement | null>; height?: number; onHeight: SetCardHeight }) {
  const [dragging, setDragging] = useState(false);
  const [measured, setMeasured] = useState<number>();
  const stop = useRef<(() => void) | null>(null);
  const now = () => body.current?.offsetHeight || CARD_MIN_PX;
  useLayoutEffect(() => setMeasured(body.current?.offsetHeight || undefined));
  useEffect(() => () => stop.current?.(), []);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stop.current?.();
    setDragging(true);
    stop.current = dragHeight(now(), e.clientY, onHeight, () => { stop.current = null; setDragging(false); });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = cardKeyHeight(e.key, height ?? now());
    if (next === undefined) return;
    e.preventDefault();
    onHeight(next, true);
  };
  const max = maxCardHeight(viewport());
  return (
    <div
      role="separator" aria-orientation="horizontal" aria-label={SAY().label(title)} aria-valuemin={CARD_MIN_PX} aria-valuemax={max}
      aria-valuenow={height ?? (measured === undefined ? CARD_MIN_PX : Math.max(CARD_MIN_PX, Math.min(measured, max)))} tabIndex={0}
      title={SAY().hint} onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={() => onHeight(null, true)}
      className={cn(
        "absolute inset-x-0 -bottom-1 z-10 h-2 cursor-row-resize touch-none outline-hidden pointer-coarse:-bottom-2 pointer-coarse:h-4",
        "after:absolute after:top-1/2 after:left-1/2 after:h-1 after:w-8 after:-translate-x-1/2 after:-translate-y-1/2 after:rounded-full after:bg-muted-foreground/40 after:opacity-0 after:transition-opacity motion-reduce:after:transition-none",
        "group-focus-within/slot:after:opacity-100 group-hover/slot:after:opacity-100 pointer-coarse:after:opacity-100 hover:after:bg-ring focus-visible:after:bg-ring",
        dragging && "after:bg-ring after:opacity-100",
      )}
    />
  );
}
