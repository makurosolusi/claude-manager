import { useEffect, useRef, useState, type RefObject } from "react";
import { settle } from "@/lib/workspace.dock.rule.ts";
import type { DockCardId } from "@/lib/workspace.layout.ts";

/**
 * Whether the owner points at `box` with a mouse or has the focus in it; `on` false: never. Scrolling it, or coming back to the tab,
 * calls `onLook`: a moment where cards may move.
 */
function useHeld(box: RefObject<HTMLElement | null>, onLook: () => void): boolean {
  const [points, setPoints] = useState(false);
  const [focused, setFocused] = useState(false);
  const look = useRef(onLook);
  look.current = onLook;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const over = (e: PointerEvent) => { if (e.pointerType === "mouse") setPoints(true); };
    const out = () => setPoints(false);
    const focusIn = () => setFocused(true);
    const focusOut = (e: FocusEvent) => { if (!el.contains(e.relatedTarget as Node | null)) setFocused(false); };
    // Capture: the docked column scrolls itself, the drawer's scroll box is its parent.
    const scroll = (e: Event) => { const t = e.target as Node; if (t === el || (t !== document && t.contains(el))) look.current(); };
    const back = () => { if (document.visibilityState === "visible") look.current(); };
    el.addEventListener("pointerover", over);
    el.addEventListener("pointerleave", out);
    el.addEventListener("focusin", focusIn);
    el.addEventListener("focusout", focusOut);
    document.addEventListener("scroll", scroll, true);
    document.addEventListener("visibilitychange", back);
    return () => {
      el.removeEventListener("pointerover", over);
      el.removeEventListener("pointerleave", out);
      el.removeEventListener("focusin", focusIn);
      el.removeEventListener("focusout", focusOut);
      document.removeEventListener("scroll", scroll, true);
      document.removeEventListener("visibilitychange", back);
    };
  }, [box]);
  // A click also leaves the focus behind: only a focus he can see (keyboard, a text field) holds the cards, and one that still exists.
  const active = focused && typeof document !== "undefined" ? document.activeElement : null;
  return points || (!!active && !!box.current?.contains(active) && active.matches(":focus-visible"));
}

/**
 * The cards on screen now, and the ones that wait until the owner looks away, scrolls or returns (`join` lets them in at once).
 * `ready` false (the first reads still run): cards join as they come.
 */
export function useSettled(box: RefObject<HTMLElement | null>, wanted: readonly DockCardId[], kept: readonly DockCardId[], ready: boolean) {
  const [, setLooks] = useState(0);
  const before = useRef<readonly DockCardId[]>([]);
  const free = useRef(true);
  const join = () => { free.current = true; setLooks((n) => n + 1); };
  const waits = useRef(0);
  const held = useHeld(box, () => { if (waits.current > 0) join(); });
  const now = settle(before.current, wanted, kept, held && ready && !free.current);
  useEffect(() => {
    before.current = now.shown;
    waits.current = now.waiting.length + now.shown.filter((id) => !wanted.includes(id)).length;
    free.current = false;
  });
  return { ...now, join };
}
