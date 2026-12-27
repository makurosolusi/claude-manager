import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { CHAT_COLUMN_ID } from "../lib/workspace.mention.ts";
import { words } from "../../lang/lang.ts";

/** localStorage key of the panel width the owner dragged to. */
export const PANEL_WIDTH_KEY = "cm-workspace-panel-width";
export const PANEL_MIN_PX = 320;
export const PANEL_DEFAULT_PX = 416;
/** Width of a minimized panel: room for its restore button. */
export const SLIM_PX = 40;
/** Room the chat keeps beside the panel, in px. */
const CHAT_MIN_PX = 400;
const KEY_STEP_PX = 16;

interface Sized { id: string; offsetWidth: number }
interface Row { clientWidth: number; children: ArrayLike<unknown> }
type StyleOf = (el: never) => { position?: string; paddingLeft?: string; paddingRight?: string };

/**
 * The width the chat and the panel really share: the row without its padding and without every other child that stands in it
 * (the projects list). A child taken out of the flow (a drawer, the skip link) takes no room.
 */
export function sharedRoom(row: Row, panel: unknown, styleOf: StyleOf): number {
  const pad = styleOf(row as never);
  let room = row.clientWidth - (parseFloat(pad.paddingLeft ?? "") || 0) - (parseFloat(pad.paddingRight ?? "") || 0);
  for (const el of Array.from(row.children) as Sized[]) {
    if (el === panel || el.id === CHAT_COLUMN_ID || /absolute|fixed/.test(styleOf(el as never).position ?? "")) continue;
    room -= el.offsetWidth;
  }
  return room;
}

/**
 * The chat's flex classes. Beside a panel its basis is its least width (400 px; 320 px beside a maximized one, as CHAT_MIN_PX and
 * MAXED_CHAT_PX) and the panel, which shrinks 10000 times as fast, gives way first: only a panel already at its minimum makes the
 * chat narrower, so the page never scrolls sideways.
 */
export const chatFlex = (beside: boolean, max: boolean): string => (!beside ? "flex-1" : max ? "flex-[1_1_20rem]" : "flex-[1_1_25rem]");

/** A panel width kept between the minimum and what leaves the chat its room; `avail` is the width the two share. */
export function clampPanelWidth(w: number, avail: number): number {
  return Math.round(Math.max(PANEL_MIN_PX, Math.min(w, avail - CHAT_MIN_PX)));
}

/** Room the chat keeps beside a maximized panel. */
export const MAXED_CHAT_PX = 320;
/** The CSS width of a maximized panel. */
export const maxedWidth = (): string => `calc(100% - ${MAXED_CHAT_PX}px)`;

const SAY = words(
  { resize: "Resize panel", how: "Drag to resize, double-click to reset" },
  { resize: "Ubah ukuran panel", how: "Seret untuk ubah ukuran, klik dua kali untuk reset" },
);

function readWidth(key: string, fallback: number): number {
  try { return Number(localStorage.getItem(key)) || fallback; } catch { return fallback; }
}
function saveWidth(key: string, w: number): void {
  try { localStorage.setItem(key, String(w)); } catch { /* storage blocked: the width holds for this page view only */ }
}

/**
 * Hosts the right panel beside the chat with a drag handle on its left edge (pointer or arrow keys; double-click resets).
 * The width is remembered. The split owns the width and the left border; the panel only fills the box (`flex-1`).
 * Below 1024 px it steps out of the way (`display: contents`) and the panel is its own sheet; the panel is never remounted.
 * `widthKey`/`defaultWidth`: a second split (the Tasks panel) remembers its own width.
 */
export function PanelSplit({ wide, open, children, widthKey = PANEL_WIDTH_KEY, defaultWidth = PANEL_DEFAULT_PX, max = false, min = false }: { wide: boolean; open: boolean; children: ReactNode; widthKey?: string; defaultWidth?: number; /** Minimized: a slim bar (SLIM_PX) wide; the children stay mounted. */ min?: boolean; /** Maximized: the panel takes all but MAXED_CHAT_PX of the row; the dragged width is kept for when it is restored. */ max?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => readWidth(widthKey, defaultWidth));
  const avail = () => {
    const row = box.current?.parentElement;
    return row ? sharedRoom(row, box.current, getComputedStyle) : innerWidth;
  };
  const set = (w: number, persist: boolean) => {
    const next = clampPanelWidth(w, avail());
    setWidth(next);
    if (persist) saveWidth(widthKey, next);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const right = box.current!.getBoundingClientRect().right;
    const from = e.clientX;
    const move = (ev: globalThis.PointerEvent) => set(right - ev.clientX, false);
    const up = (ev: globalThis.PointerEvent) => {
      // A click that did not drag asks for no width: a panel squeezed by the window keeps its remembered one.
      if (ev.clientX !== from) set(right - ev.clientX, true);
      document.body.style.removeProperty("cursor");
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    document.body.style.cursor = "col-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const now = box.current?.offsetWidth || width; // the layout may hold it narrower than remembered; a step starts from what is seen
    const next = e.key === "ArrowLeft" ? now + KEY_STEP_PX : e.key === "ArrowRight" ? now - KEY_STEP_PX : e.key === "Home" ? PANEL_MIN_PX : e.key === "End" ? Infinity : null;
    if (next === null) return;
    e.preventDefault();
    set(next, true);
  };
  // One element tree for both sizes: the slot of `children` never moves, so crossing 1024 px keeps the panel (and its edits) mounted.
  return (
    <div ref={box} hidden={wide && !open} style={wide ? { width: min ? SLIM_PX : max ? maxedWidth() : width } : undefined} className={wide ? `relative flex min-h-0 border-l [&[hidden]]:hidden ${min ? "min-w-0 flex-none" : "min-w-80 grow-0 shrink-10000"}` : "contents"}>
      {wide && !max && !min && <div
        role="separator"
        aria-orientation="vertical"
        aria-label={SAY().resize}
        aria-valuemin={PANEL_MIN_PX}
        aria-valuenow={width}
        tabIndex={0}
        title={SAY().how}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onDoubleClick={() => set(defaultWidth, true)}
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize outline-hidden after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:bg-transparent after:transition-colors hover:after:bg-ring/60 focus-visible:after:bg-ring motion-reduce:after:transition-none"
      />}
      {children}
    </div>
  );
}
