import { useCallback, useEffect, useState } from "react";
import { parseHash } from "@/lib/hash.route.ts";

/** Chat column: fluid up to 1120 px, centered in the free width (docked board or not). Wide blocks (tool groups, code, diffs, cards) use all of it. */
export const CHAT_COLUMN = "mx-auto w-full max-w-[1120px] px-4";
/** Reading width of prose (a reply, a user bubble), left-aligned inside the column. */
export const PROSE_MAX = "max-w-[880px]";
/** Width of the docked Work board, in px (the class `w-[360px]` in work.board.tsx). */
export const DOCK_PX = 360;
/** Chat area width from which the board docks: a 680 px chat column stays beside the 360 px dock. */
export const DOCK_MIN_AREA = 1040;
/** localStorage key of the docked board's open/closed choice. */
export const DOCK_KEY = "cm-workspace-work-dock";
/** DOM id of the Work board panel (the toggle's `aria-controls`). */
export const WORK_BOARD_ID = "work-board";

/** True when the chat area (px) is wide enough to dock the board beside the chat. */
export const dockFits = (areaWidth: number) => areaWidth >= DOCK_MIN_AREA;

/** The remembered choice: open unless the stored value is exactly "closed" (junk, missing or blocked storage means open). */
export function readDockPref(): boolean {
  try { return localStorage.getItem(DOCK_KEY) !== "closed"; } catch { return true; }
}

/** Saves the open/closed choice; blocked storage only loses the memory, the choice holds for this page view. */
export function writeDockPref(open: boolean) {
  try { localStorage.setItem(DOCK_KEY, open ? "open" : "closed"); } catch { /* storage blocked: not remembered */ }
}

/** What shows: a docked board follows the remembered choice, the overlay (chat too narrow) follows this view's own choice. */
export const boardVisible = (fits: boolean, pref: boolean, overlay: boolean) => (fits ? pref : overlay);

const wantsBoard = () => parseHash(location.hash).params.get("board") === "1";

/** Reports the element's width now and at every resize; returns the stop function. No observer support: only the first reading. */
export function watchWidth(el: Pick<HTMLElement, "clientWidth">, onWidth: (px: number) => void, Observer: typeof ResizeObserver | undefined = globalThis.ResizeObserver): () => void {
  const measure = () => onWidth(el.clientWidth);
  measure();
  if (!Observer) return () => {};
  const ro = new Observer(measure);
  ro.observe(el as Element);
  return () => ro.disconnect();
}

/**
 * The Work board's place: docked beside the chat when the measured element is wide enough (open/closed remembered),
 * otherwise an overlay that starts closed. `?board=1` always opens it, also on a hash change within the same chat.
 * Put the returned `layoutRef` on the element: a callback ref, because that element mounts only after the chat has
 * loaded (earlier renders return a skeleton), so a ref object read in a mount effect would measure nothing, once.
 */
export function useWorkDock() {
  const [layout, layoutRef] = useState<HTMLElement | null>(null);
  const [fits, setFits] = useState(false);
  const [pref, setPref] = useState(readDockPref);
  const [overlay, setOverlay] = useState(wantsBoard);
  useEffect(() => (layout ? watchWidth(layout, (px) => setFits(dockFits(px))) : undefined), [layout]);
  const show = useCallback(() => { setOverlay(true); setPref(true); writeDockPref(true); }, []);
  useEffect(() => {
    const onHash = () => { if (wantsBoard()) show(); };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, [show]);
  const open = boardVisible(fits, pref, overlay);
  const set = useCallback((next: boolean) => {
    if (fits) { setPref(next); writeDockPref(next); } else setOverlay(next);
  }, [fits]);
  return { layoutRef, docked: fits, open, toggle: () => set(!open), close: () => set(false), show };
}
