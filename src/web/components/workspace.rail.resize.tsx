import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { clampRailWidth, RAIL_DEFAULT_PX, RAIL_MIN_PX, RAIL_MAX_PX, railKeyWidth, readRailWidth, saveRailWidth } from "@/lib/workspace.rail.width.ts";

/** Marks the collapsed icon strip inside the pane: the handle hides while it is there (`has-` on the aside). */
export const RAIL_COLLAPSED_ATTR = "data-rail-collapsed";

/**
 * The wide projects pane with a drag handle on its right edge (pointer or ←/→ in 16 px steps; double-click resets).
 * The width is read after the first paint and remembered. The 390 px drawer is not this component: it has no handle.
 */
export function ResizableRail({ className, children }: { className?: string; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(RAIL_DEFAULT_PX);
  useEffect(() => setWidth(clampRailWidth(readRailWidth(), innerWidth)), []); // storage is read after hydration, never during render
  const set = (w: number, persist: boolean) => {
    const next = clampRailWidth(w, innerWidth);
    setWidth(next);
    if (persist) saveRailWidth(next);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const left = box.current!.getBoundingClientRect().left;
    const move = (ev: globalThis.PointerEvent) => set(ev.clientX - left, false);
    const up = (ev: globalThis.PointerEvent) => {
      set(ev.clientX - left, true);
      document.body.style.removeProperty("cursor");
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    document.body.style.cursor = "col-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = railKeyWidth(e.key, width);
    if (next === null) return;
    e.preventDefault();
    set(next, true);
  };
  return (
    <aside ref={box} style={{ width }} className={`group/rail relative flex-none border-r bg-card/40 ${className ?? ""}`}>
      {children}
      <div
        role="separator" aria-orientation="vertical" aria-label="Resize chats pane" aria-valuemin={RAIL_MIN_PX} aria-valuemax={RAIL_MAX_PX} aria-valuenow={width} tabIndex={0}
        title="Drag to resize, double-click to reset" onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={() => set(RAIL_DEFAULT_PX, true)}
        className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none outline-hidden after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:bg-transparent after:transition-colors hover:after:bg-ring/60 focus-visible:after:bg-ring group-has-[[data-rail-collapsed]]/rail:hidden motion-reduce:after:transition-none"
      />
    </aside>
  );
}
