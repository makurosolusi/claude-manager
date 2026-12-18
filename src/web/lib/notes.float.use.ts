// State of the floating Notes panel: viewport, remembered placement, and the drag and resize gestures.
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { dockWidth, dodgeRect, moveRect, readPref, resizeRect, writePref, SHEET_BELOW_PX, type PanelPref, type Rect } from "./notes.float.ts";

export type Gesture = "move" | "resize";

/** CSS variable (on <html>) holding the width the docked panel takes from the Workspace; `workspace.frame` pads itself by it. */
export const DOCK_VAR = "--notes-dock";
/** The chat composer (its Send button) is the one thing a floating panel must not cover. */
const COMPOSER_DOM_ID = "workspace-composer";

/** Where the composer is on screen, or null when this page has none. */
function composerRect(): Rect | null {
  const r = document.getElementById(COMPOSER_DOM_ID)?.getBoundingClientRect();
  return r && r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
}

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
  // On open and when the window changes size, a floating panel steps off the composer (kept in view, not remembered).
  useEffect(() => {
    if (sheet || live.current.docked) return;
    const rect = dodgeRect(live.current.rect, composerRect(), vw, vh);
    if (rect !== live.current.rect) setPref({ ...live.current, rect });
  }, [vw, vh, sheet, pref.docked]);
  // A docked panel keeps the chat column free of it: the workspace frame pads itself by this much.
  const reserve = !sheet && pref.docked ? dockWidth(pref.rect.w, vw) : 0;
  useEffect(() => {
    document.documentElement.style.setProperty(DOCK_VAR, `${reserve}px`);
    return () => { document.documentElement.style.removeProperty(DOCK_VAR); };
  }, [reserve]);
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
      const rect = next(ev);
      update({ ...live.current, rect: !start.docked ? dodgeRect(rect, composerRect(), innerWidth, innerHeight) : rect });
    };
    addEventListener("pointermove", move); addEventListener("pointerup", end); addEventListener("pointercancel", end);
  }, [update]);

  return { pref, sheet, active, begin, toggleDock, vw, vh, dockW: dockWidth(pref.rect.w, vw) };
}
