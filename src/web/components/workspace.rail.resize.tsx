import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { clampRailWidth, RAIL_DEFAULT_PX, RAIL_MIN_PX, RAIL_MAX_PX, railKeyWidth, readRailWidth, saveRailWidth } from "@/lib/workspace.rail.width.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { pane: "Projects and chats", resize: "Resize chats pane", resizeNamed: (name: string) => `Resize ${name}`, hint: "Drag to resize, double-click to reset" },
  { pane: "Proyek dan chat", resize: "Ubah lebar panel chat", resizeNamed: (name) => `Ubah lebar ${name}`, hint: "Seret untuk mengubah ukuran, klik dua kali untuk setel ulang" },
);

/** Marks the collapsed icon strip inside the pane: the handle hides while it is there (`has-` on the aside). */
export const RAIL_COLLAPSED_ATTR = "data-rail-collapsed";

/**
 * The wide projects pane with a drag handle on its right edge (pointer or ←/→ in 16 px steps; double-click resets).
 * The width is read after the first paint and remembered. The 390 px drawer is not this component: it has no handle.
 */
export function ResizableRail({ className, label, children }: { className?: string; /** What the pane holds when it is not the chat list. */ label?: string; children: ReactNode }) {
  const box = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(RAIL_DEFAULT_PX);
  const [dragging, setDragging] = useState(false); // no easing under the pointer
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
      setDragging(false);
      document.body.style.removeProperty("cursor");
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    setDragging(true);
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
    // The compact chats rail (52 px) beside the 52 px projects strip is 104 px; the width eases over 150 ms once the saved state is read, and not at all for reduced motion.
    <aside ref={box} aria-label={label ?? SAY().pane} style={{ "--rail-w": `${width}px` } as CSSProperties}
      className={`group/rail relative w-(--rail-w) flex-none border-r bg-card/40 has-[[data-rail-compact]]:w-26 has-[[data-rail-ready]]:motion-safe:transition-[width] has-[[data-rail-ready]]:motion-safe:duration-150 ${dragging ? "motion-safe:transition-none!" : ""} ${className ?? ""}`}>
      {children}
      <div
        role="separator" aria-orientation="vertical" aria-label={label ? SAY().resizeNamed(label) : SAY().resize} aria-valuemin={RAIL_MIN_PX} aria-valuemax={RAIL_MAX_PX} aria-valuenow={width} tabIndex={0}
        title={SAY().hint} onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={() => set(RAIL_DEFAULT_PX, true)}
        className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none outline-hidden after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:bg-transparent after:transition-colors hover:after:bg-ring/60 focus-visible:after:bg-ring group-has-[[data-rail-collapsed]]/rail:hidden motion-reduce:after:transition-none"
      />
    </aside>
  );
}
