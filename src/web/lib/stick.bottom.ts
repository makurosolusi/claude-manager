/** Pure rules behind the chat's stick-to-bottom and Jump to latest (the hook and button only wire them to the DOM). */

/** Distance from the bottom, in px, within which the view counts as "at the bottom". */
export const AT_BOTTOM_PX = 48;

/** True when the scroll box shows its end (within `px`). */
export function isAtBottom(m: { scrollHeight: number; scrollTop: number; clientHeight: number }, px = AT_BOTTOM_PX): boolean {
  return m.scrollHeight - m.scrollTop - m.clientHeight < px;
}

/** Messages appended while the reader is away from the bottom; reaching the bottom (or a shorter list) starts again from zero. */
export function unseenAfter(prev: number, before: number, now: number, atBottom: boolean): number {
  if (atBottom || now < before) return 0;
  return prev + (now - before);
}

/** True for End, Cmd+Down or Ctrl+End pressed outside a text field: the keys that jump to the newest message. */
export function isJumpKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; defaultPrevented?: boolean }, target: { tagName?: string; isContentEditable?: boolean } | null): boolean {
  if (e.defaultPrevented || e.altKey || e.shiftKey) return false;
  const tag = target?.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return false;
  if (e.key === "End") return !e.metaKey;
  return e.key === "ArrowDown" && e.metaKey && !e.ctrlKey;
}
