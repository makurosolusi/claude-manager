/** Pure rules behind the chat's stick-to-bottom and Jump to latest (the hook and button only wire them to the DOM). */

/** Distance from the bottom, in px, within which the view counts as "at the bottom". */
export const AT_BOTTOM_PX = 48;
/** A smooth jump is over once the box is this close to its end (sub-pixel rounding). */
const REACHED_PX = 2;

interface Metrics { scrollHeight: number; scrollTop: number; clientHeight: number }

/** True when the scroll box shows its end (within `px`). */
export function isAtBottom(m: Metrics, px = AT_BOTTOM_PX): boolean {
  return m.scrollHeight - m.scrollTop - m.clientHeight < px;
}

/** Where the reader is after a scroll or a size change. While a smooth jump animates the answer stays "at the bottom" (the
 *  in-between positions say nothing about the reader) until the box really reaches its end. */
export function nextStick(m: Metrics, jumping: boolean): { atBottom: boolean; jumping: boolean } {
  if (!jumping) return { atBottom: isAtBottom(m), jumping: false };
  return { atBottom: true, jumping: !isAtBottom(m, REACHED_PX) };
}

/** A smooth jump just ended (scrollend): true when it stopped short of the end (content grew meanwhile) and must be finished by hand. */
export function jumpStoppedShort(m: Metrics, jumping: boolean): boolean {
  return jumping && !isAtBottom(m, REACHED_PX);
}

/** Room kept above the first line of an answer the view stands at. */
export const ANSWER_MARGIN_PX = 16;

/** Where to put the view so an answer reads from its first line (`top`, px into the content); null when that line shows at the end anyway. */
export function standAt(m: Metrics, top: number): number | null {
  return top < m.scrollHeight - m.clientHeight ? Math.max(0, top - ANSWER_MARGIN_PX) : null;
}

/** The first named row that shows at `scrollTop` (rows are in order; `base` is what their offsetTop counts before the box's content). */
export function firstShown<T extends { offsetTop: number; offsetHeight: number; id: string }>(rows: ArrayLike<T>, scrollTop: number, base: number): T | null {
  let low = 0, high = rows.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (rows[mid]!.offsetTop - base + rows[mid]!.offsetHeight > scrollTop) high = mid;
    else low = mid + 1;
  }
  while (low < rows.length && !rows[low]!.id) low++;
  return rows[low] ?? null;
}

/** Messages appended while the reader is away from the bottom; reaching the bottom (or a shorter list) starts again from zero. */
export function unseenAfter(prev: number, before: number, now: number, atBottom: boolean): number {
  if (atBottom || now < before) return 0;
  return prev + (now - before);
}

/** Roles whose widgets own End and the arrow keys. */
const OWN_KEYS = '[role="dialog"],[role="alertdialog"],[role="listbox"],[role="tree"],[role="slider"],[role="grid"],[role="menu"],[role="tablist"],[role="combobox"],[role="textbox"],[role="spinbutton"]';

interface KeyTarget { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown }

/** True for End, Cmd+Down or Ctrl+End that is meant for the chat: pressed on the page itself or inside the chat `pane`, never in a text
 *  field, an open dialog, another widget that uses those keys, or while an IME is composing. */
export function isJumpKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; defaultPrevented?: boolean; isComposing?: boolean },
  target: KeyTarget | null,
  pane: { contains: (n: never) => boolean } | null,
): boolean {
  if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return false;
  const tag = target?.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return false;
  const onPage = !target || tag === "BODY" || tag === "HTML";
  if (!onPage && !pane?.contains(target as never)) return false;
  if (target?.closest?.(OWN_KEYS)) return false;
  if (e.key === "End") return !e.metaKey;
  return e.key === "ArrowDown" && e.metaKey && !e.ctrlKey;
}
