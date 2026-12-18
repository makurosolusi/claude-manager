// State of the floating Notes panel: viewport, remembered placement, and the drag and resize gestures.
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { moveRect, readPref, resizeRect, writePref, SHEET_BELOW_PX, type PanelPref, type Rect } from "./notes.float.ts";

export type Gesture = "move" | "resize";

/** The window size, kept current. */
export function useViewport(): { vw: number; vh: number } {
  const [size, setSize] = useState(() => ({ vw: innerWidth, vh: innerHeight }));
  useEffect(() => {
    const on = () => setSize({ vw: innerWidth, vh: innerHeight });
    addEventListener("resize", on);
    return () => removeEventListener("resize", on);
  }, []);
  return size;
}

/** The panel's remembered placement plus `begin`, which a header (move) or a handle (resize) calls on pointer down. */
export function usePanelPlacement() {
  const { vw, vh } = useViewport();
  const [pref, setPref] = useState<PanelPref>(() => readPref(vw, vh));
  const [active, setActive] = useState<Gesture | null>(null);
  const live = useRef(pref);
  live.current = pref;
  const sheet = vw < SHEET_BELOW_PX;

  const update = useCallback((next: PanelPref) => { setPref(next); writePref(next); }, []);
  const toggleDock = useCallback(() => update({ ...live.current, docked: !live.current.docked }), [update]);

  const begin = useCallback((e: ReactPointerEvent, kind: Gesture) => {
    if (e.button !== 0 || (e.target as Element).closest("button, a, input")) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, rect: live.current.rect, docked: live.current.docked };
    const next = (ev: PointerEvent): Rect => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      return kind === "move" ? moveRect(start.rect, dx, dy, innerWidth, innerHeight) : resizeRect(start.rect, dx, dy, innerWidth, innerHeight, start.docked);
    };
    setActive(kind);
    const move = (ev: PointerEvent) => setPref({ ...live.current, rect: next(ev) });
    const end = (ev: PointerEvent) => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", end); removeEventListener("pointercancel", end);
      setActive(null);
      update({ ...live.current, rect: next(ev) });
    };
    addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
  }, [update]);

  return { pref, sheet, active, begin, toggleDock, vw, vh };
}
