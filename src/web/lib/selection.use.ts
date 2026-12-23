import { useCallback, useEffect, useRef, useState } from "react";
import { takeEscape } from "@/lib/escape.ts";
import { acceptSelection, SELECT_SOURCE_ATTR, type Closest } from "@/lib/selection.filter.ts";

/** Marks the toolbar itself: a press inside it is not "outside". */
export const SELECT_TOOLBAR_ATTR = "data-select-toolbar";
/** The page waits this long after a touch ends before it reads the (native, long-press) selection, ms. */
const TOUCH_SETTLE_MS = 250;

/** A readable selection: its text and where it is on screen (viewport pixels). */
export interface PageSelection { text: string; rect: { top: number; bottom: number; left: number; width: number }; /** Where it came from: the `data-select-source` value of its region (chat, preview), "" when unnamed. */ source: string }

const elementOf = (n: Node | null): Closest | null => (n ? (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement) : null);

/** The current selection when it passes the filter, else null. */
export function readSelection(): PageSelection | null {
  const s = getSelection();
  if (!s || s.isCollapsed || s.rangeCount === 0) return null;
  const anchor = elementOf(s.anchorNode);
  const text = acceptSelection(s.toString(), [anchor, elementOf(s.focusNode)]);
  if (!text) return null;
  const r = s.getRangeAt(0).getBoundingClientRect();
  const source = (anchor as Element | null)?.closest(`[${SELECT_SOURCE_ATTR}]`)?.getAttribute(SELECT_SOURCE_ATTR) ?? "";
  return { text, source, rect: { top: r.top, bottom: r.bottom, left: r.left, width: r.width } };
}

/**
 * The accepted selection on the page. Shown after a mouse release, a shift/arrow key, or (touch) a settled selectionchange after
 * touchend; hidden on Escape, scroll, a press outside the toolbar or a collapsed selection. `held` keeps it while a form in the
 * toolbar has focus (that focus collapses the page selection and may scroll).
 */
export function useSelection(held: boolean): { selection: PageSelection | null; hide: () => void } {
  const [selection, setSelection] = useState<PageSelection | null>(null);
  const holding = useRef(held);
  holding.current = held;
  const shown = useRef(false);
  shown.current = selection !== null;
  const hide = useCallback(() => setSelection(null), []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let touched = false;
    const read = () => { if (!holding.current) setSelection(readSelection()); };
    const later = (ms: number) => { clearTimeout(timer); timer = setTimeout(read, ms); };
    const inToolbar = (e: Event) => (e.target as Element | null)?.closest?.(`[${SELECT_TOOLBAR_ATTR}]`);
    const onUp = (e: Event) => { if (!inToolbar(e)) later(0); };
    const onKeyUp = (e: KeyboardEvent) => { if (e.shiftKey || e.key.startsWith("Arrow")) later(0); };
    const onTouchEnd = () => { touched = true; later(TOUCH_SETTLE_MS); };
    const onChange = () => { if (touched) later(TOUCH_SETTLE_MS); else if (getSelection()?.isCollapsed && !holding.current) setSelection(null); };
    const onKey = (e: KeyboardEvent) => { if (shown.current && takeEscape(e)) setSelection(null); };
    const onScroll = () => { if (!holding.current) setSelection(null); };
    const onDown = (e: Event) => { if (!inToolbar(e)) { touched = false; setSelection(null); } };
    document.addEventListener("mouseup", onUp);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("touchend", onTouchEnd);
    document.addEventListener("selectionchange", onChange);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, []);
  return { selection, hide };
}
