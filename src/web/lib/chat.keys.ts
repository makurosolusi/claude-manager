import { useEffect, useRef } from "react";
import { nativeLayerOpen } from "./escape.ts";
import { messageKeyOf } from "./shortcuts.ts";
import type { useStickToEnd } from "./stick.bottom.use.ts";

// J and K go from message to message in the open chat, G to the newest (IMPROVE H13).

/** Marks the part of the page where the keys work besides the bare page: the open chat, not the lists beside it (they have their own J and K). */
export const CHAT_KEYS_ATTR = "data-chat-keys";
/** Marks the row a message starts in: his own, or the first of a reply. It has the message's heading. */
export const MESSAGE_ATTR = "data-message";
/** Room above the message he goes to; one this close to the top is the one he reads. */
export const TOP_GAP_PX = 16;

/**
 * Index of the message to go to, or null at the end of the way. `tops`: where each message starts, from the top of the box (px); `here`: the
 * one with the focus, when it is still on the screen. Without one it goes from what stands at the top.
 */
export function messageStep(tops: readonly number[], delta: 1 | -1, here: number): number | null {
  const next = here >= 0 ? here + delta : delta > 0 ? tops.findIndex((t) => t > TOP_GAP_PX + 1) : tops.findLastIndex((t) => t < TOP_GAP_PX - 1);
  return next >= 0 && next < tops.length ? next : null;
}

type Scroll = Pick<ReturnType<typeof useStickToEnd>, "ref" | "hold" | "jump" | "follow">;

function step(scroll: Scroll, delta: 1 | -1): void {
  const box = scroll.ref.current;
  if (!box) return;
  const edge = box.getBoundingClientRect();
  const rows = [...box.querySelectorAll<HTMLElement>(`[${MESSAGE_ATTR}]`)];
  const here = rows.findIndex((r) => r === document.activeElement);
  const at = here >= 0 ? rows[here]!.getBoundingClientRect() : null;
  const to = messageStep(rows.map((r) => r.getBoundingClientRect().top - edge.top), delta, at && at.bottom > edge.top && at.top < edge.bottom ? here : -1);
  const row = to === null ? undefined : rows[to];
  if (!row) return;
  row.tabIndex = -1;
  row.focus({ preventScroll: true });
  const place = (el: HTMLElement) => row.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - TOP_GAP_PX;
  if (place(box) >= box.scrollHeight - box.clientHeight) scroll.follow(); // the end comes first: the view follows the chat again
  else scroll.hold(place);
}

/** One listener for the open chat. A key a list used, one typed into a field and one under a dialog are not for it. */
export function useChatKeys(scroll: Scroll): void {
  const latest = useRef(scroll);
  latest.current = scroll;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const does = messageKeyOf(e, target);
      if (!does || nativeLayerOpen() || !(target === document.body || target?.closest(`[${CHAT_KEYS_ATTR}]`))) return;
      e.preventDefault();
      if (does === "newest") latest.current.jump();
      else step(latest.current, does === "next" ? 1 : -1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
