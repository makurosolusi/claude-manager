import { useCallback, useEffect, useRef, useState } from "react";
import { isJumpKey, jumpStoppedShort, nextStick, unseenAfter } from "@/lib/stick.bottom.ts";

/** Keeps a scroll box pinned to its end while the reader is at the end (also as streamed content grows) and leaves it alone once they
 *  scroll up. `count` is the number of messages shown, so the Jump to latest button can say how many arrived while scrolled up. */
export function useStickToEnd(count = 0) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** A smooth jump is animating: scroll events in between must not read as the reader scrolling up. */
  const jumping = useRef(false);
  const watched = useRef<{ el: HTMLElement; ro: ResizeObserver } | null>(null);
  const seen = useRef(count);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const pin = () => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };
  const onScroll = useCallback(() => {
    const el = ref.current;
    // A box behind another tab has no height and says nothing about the reader.
    if (!el || el.clientHeight === 0) return;
    const next = nextStick(el, jumping.current);
    jumping.current = next.jumping;
    stick.current = next.atBottom;
    setAtBottom(next.atBottom);
    if (next.atBottom) setUnseen(0);
  }, []);
  /** The browser finished its smooth scroll: whatever happened, the jump is over. */
  const onScrollEnd = useCallback(() => {
    const el = ref.current;
    // The target was measured when the jump began; streamed content may have grown since, so finish at the true end.
    if (el && jumpStoppedShort(el, jumping.current)) el.scrollTop = el.scrollHeight;
    jumping.current = false;
    onScroll();
  }, [onScroll]);
  /** The reader took the wheel or a finger: a running jump is theirs to override. */
  const onUserScroll = useCallback(() => {
    jumping.current = false;
  }, []);
  // Every render: new events, cards and pending sends all re-render; a no-op while the reader is scrolled up. Content that grows
  // or shrinks without a render of this component (streamed text) is caught by the observer on the box's content.
  useEffect(() => {
    pin();
    const el = ref.current;
    if (el === (watched.current?.el ?? null) || typeof ResizeObserver !== "function") return;
    watched.current?.ro.disconnect();
    watched.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => { pin(); onScroll(); });
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    watched.current = { el, ro };
  });
  useEffect(() => () => watched.current?.ro.disconnect(), []);
  useEffect(() => {
    // Read the refs now: React may run the updater after the next line has moved them.
    const before = seen.current;
    const atEnd = stick.current;
    seen.current = count;
    setUnseen((n) => unseenAfter(n, before, count, atEnd));
  }, [count]);
  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    stick.current = true;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    jumping.current = !calm;
    // The button vanishes on arrival; focus moves to the transcript so keyboard users keep their place.
    el.focus({ preventScroll: true });
    el.scrollTo({ top: el.scrollHeight, behavior: calm ? "auto" : "smooth" });
    setAtBottom(true);
    setUnseen(0);
  }, []);
  /** The owner just sent a message: show it at once (streamed output never does this, only their own send). */
  const follow = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    stick.current = true;
    el.scrollTop = el.scrollHeight;
    setAtBottom(true);
    setUnseen(0);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = ref.current;
      // A box behind another tab (no height) must not answer.
      if (!el || el.clientHeight === 0 || !isJumpKey(e, e.target as HTMLElement | null, el.parentElement ?? el)) return;
      e.preventDefault();
      jump();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [jump]);
  return { ref, onScroll, onScrollEnd, onUserScroll, atBottom, unseen, jump, follow };
}
