// A terminal being dragged (docs/plans/terminal-window-screen-t2598.md, Slice 6): what the drag carries, and where it ended.

/** The private type of a dragged terminal. No plain text goes with it, so a drop on a text box writes nothing. */
export const TERMINAL_DRAG_TYPE = "application/x-cm-terminal";
/** The place of the new window's corner, seen from the pointer: the pointer is then on the window's bar. */
const CORNER = { x: -40, y: -16 };

export interface Point { x: number; y: number }

/** Begins the drag of `shell`. A page may read only the types while something is dragged over it, so one of them names the terminal. */
export function carryTerminal(data: DataTransfer, shell: string): void {
  data.setData(TERMINAL_DRAG_TYPE, shell);
  data.setData(`${TERMINAL_DRAG_TYPE}.${shell}`, shell);
  data.effectAllowed = "move";
}

/** The one of `ids` that is dragged, or null: something else, or a terminal this list does not know. */
export function carriedTerminal(types: readonly string[], ids: readonly string[]): string | null {
  return ids.find((id) => types.includes(`${TERMINAL_DRAG_TYPE}.${id}`.toLowerCase())) ?? null; // the browser writes types in lower case
}

/** Where on the screen a drag was let go when that is outside this browser window and nothing took it, else null. */
export function letGoOutside(e: { screenX: number; screenY: number; dataTransfer: Pick<DataTransfer, "dropEffect"> }, win: Pick<Window, "screenX" | "screenY" | "outerWidth" | "outerHeight">): Point | null {
  if (e.dataTransfer.dropEffect !== "none" || (!e.screenX && !e.screenY)) return null; // both 0: this browser does not tell the point
  const inside = e.screenX >= win.screenX && e.screenX < win.screenX + win.outerWidth && e.screenY >= win.screenY && e.screenY < win.screenY + win.outerHeight;
  return inside ? null : { x: e.screenX, y: e.screenY };
}

/** The top left corner of a window for a terminal let go at `p`. */
export const cornerAt = (p: Point): Point => ({ x: Math.round(p.x + CORNER.x), y: Math.round(p.y + CORNER.y) });
