import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { clampDockWidth, DOCK_DEFAULT_PX, DOCK_MAX_PX, DOCK_MIN_PX, dockKeyWidth, dragDockWidth, readDockWidth, saveDockWidth } from "@/lib/dock.width.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { label: "Resize dock", hint: "Drag to resize, double-click to reset" },
  { label: "Ubah lebar Ringkasan", hint: "Seret untuk mengubah lebar, klik dua kali untuk setel ulang" },
);

/** The viewport width the clamp works against (the dock tests run without a window). */
const viewport = () => (typeof innerWidth === "number" ? innerWidth : DOCK_MAX_PX * 3);

/** The docked dock's width: the saved one, kept inside the limits; `set` clamps, and remembers the width when `persist`. */
export function useDockWidth() {
  const [width, setWidth] = useState(() => clampDockWidth(readDockWidth(), viewport()));
  const set = (w: number, persist: boolean) => {
    const next = clampDockWidth(w, viewport());
    setWidth(next);
    if (persist) saveDockWidth(next);
  };
  return { width, set, reset: () => set(DOCK_DEFAULT_PX, true) };
}

/**
 * The drag handle on the dock's left edge: pointer drag, ← / → in 16 px steps (← widens: the dock is at the right), Home / End for the
 * limits, double-click to reset. Not rendered in the drawer.
 */
export function DockResizeHandle({ width, onChange, onReset }: { width: number; onChange: (w: number, persist: boolean) => void; onReset: () => void }) {
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const [startX, startW] = [e.clientX, width];
    const move = (ev: globalThis.PointerEvent) => onChange(dragDockWidth(startW, startX, ev.clientX), false);
    const up = (ev: globalThis.PointerEvent) => {
      onChange(dragDockWidth(startW, startX, ev.clientX), true);
      document.body.style.removeProperty("cursor");
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    document.body.style.cursor = "col-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = dockKeyWidth(e.key, width);
    if (next === null) return;
    e.preventDefault();
    onChange(next, true);
  };
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={SAY().label}aria-valuemin={DOCK_MIN_PX} aria-valuemax={DOCK_MAX_PX} aria-valuenow={width} tabIndex={0}
      title={SAY().hint} onPointerDown={onPointerDown} onKeyDown={onKeyDown} onDoubleClick={onReset}
      className="absolute inset-y-0 left-0 z-10 w-2 cursor-col-resize touch-none outline-hidden after:absolute after:inset-y-0 after:left-0 after:w-0.5 after:bg-transparent after:transition-colors hover:after:bg-ring/60 focus-visible:after:bg-ring motion-reduce:after:transition-none"
    />
  );
}
