import { useCallback, useEffect, useRef, useState } from "react";
import { isJumpKey, jumpStoppedShort, nextStick, standAt, unseenAfter } from "@/lib/stick.bottom.ts";

/** How long a landing answer is placed again while the page still settles (rows off screen get their real height only once drawn). */
const LANDING_MS = 1500;
/** A scroll position this close to the one just set is that one (sub-pixel rounding), not the reader's. */
const OURS_PX = 2;

/** The finished answer the chat ends with. */
export interface Answer {
  id: string;
  /** He has neither read it nor watched it being written. */
  fresh: () => boolean;
  /** Its row on the page, once drawn. */
  node: () => HTMLElement | null;
}

/** Keeps a scroll box pinned to its end while the reader is at the end (also as streamed content grows) and leaves it alone once they
 *  scroll up. `count` is the number of messages shown, so the Jump to latest button can say how many arrived while scrolled up.
 *  A fresh `answer` too long for the box stands at its first line instead (`reading`) until they scroll or jump. */
export function useStickToEnd(count = 0, answer: Answer | null = null) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** A smooth jump is animating: scroll events in between must not read as the reader scrolling up. */
  const jumping = useRef(false);
  const watched = useRef<{ el: HTMLElement; ro: ResizeObserver } | null>(null);
  const above = useRef<ResizeObserver | null>(null);
  const seen = useRef(count);
  const known = useRef<string | null>(null);
  /** What is being placed (a fresh answer, or his old place), where that is now, and where the view was last put for it. */
  const landing = useRef<{ where: (el: HTMLElement) => number | null; reading: boolean; at: number | null; until: number } | null>(null);
  const stood = useRef(false);
  const [atBottom, setAtBottom] = useState(true);
  const [reading, setReading] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const pin = () => {
    const el = ref.current;
    if (!el || el.clientHeight === 0) return;
    const l = landing.current;
    if (l && Date.now() > l.until) landing.current = null;
    else if (l) {
      const at = l.where(el);
      if (at !== null) {
        stick.current = false;
        el.scrollTop = at;
        l.at = el.scrollTop;
        setAtBottom(false);
        setReading(l.reading);
        return;
      }
    }
    if (!stick.current) return;
    el.scrollTop = el.scrollHeight;
    if (l) l.at = el.scrollTop;
  };
  const onScroll = useCallback(() => {
    const el = ref.current;
    // A box behind another tab has no height and says nothing about the reader.
    if (!el || el.clientHeight === 0) return;
    const l = landing.current;
    if (l && l.at !== null) {
      if (Math.abs(el.scrollTop - l.at) <= OURS_PX) return;
      landing.current = null; // the reader moved: the view is theirs
    }
    const next = nextStick(el, jumping.current);
    jumping.current = next.jumping;
    stick.current = next.atBottom;
    setAtBottom(next.atBottom);
    if (next.atBottom) { setUnseen(0); setReading(false); }
  }, []);
  /** The browser finished its smooth scroll: whatever happened, the jump is over. */
  const onScrollEnd = useCallback(() => {
    const el = ref.current;
    // The target was measured when the jump began; streamed content may have grown since, so finish at the true end.
    if (el && jumpStoppedShort(el, jumping.current)) el.scrollTop = el.scrollHeight;
    jumping.current = false;
    onScroll();
  }, [onScroll]);
  /** The reader took the wheel or a finger: a running jump, or an answer still landing, is theirs to override. */
  const onUserScroll = useCallback(() => {
    jumping.current = false;
    landing.current = null;
  }, []);
  // Every render: new events, cards and pending sends all re-render; a no-op while the reader is scrolled up. Content that grows
  // or shrinks without a render of this component (streamed text) is caught by the observer on the box's content.
  useEffect(() => {
    const lands = !!answer && answer.id !== known.current && !!ref.current;
    if (!answer) landing.current = null;
    else if (lands) {
      known.current = answer.id;
      const where = (box: HTMLElement) => { const node = answer.node(); return node && standAt(box, node.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop); };
      landing.current = stick.current && answer.fresh() ? { where, reading: true, at: null, until: Date.now() + LANDING_MS } : null;
    }
    const wasAtEnd = stick.current;
    pin();
    if (lands) stood.current = wasAtEnd && !stick.current;
    const el = ref.current;
    if (el === (watched.current?.el ?? null) || typeof ResizeObserver !== "function") return;
    watched.current?.ro.disconnect();
    watched.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => { pin(); onScroll(); });
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    watched.current = { el, ro };
  });
  useEffect(() => () => { watched.current?.ro.disconnect(); above.current?.disconnect(); }, []);
  /** For the element right above the box: when it folds or opens, the text being read keeps its place on the screen. */
  const aboveRef = useCallback((node: HTMLElement | null) => {
    above.current?.disconnect();
    above.current = null;
    if (!node || typeof ResizeObserver !== "function") return;
    let height = node.offsetHeight;
    above.current = new ResizeObserver(() => {
      const by = node.offsetHeight - height;
      height += by;
      const el = ref.current;
      if (!el || by === 0) return;
      if (stick.current || landing.current) pin();
      else el.scrollTop += by;
    });
    above.current.observe(node);
  }, []);
  useEffect(() => {
    // Read the refs now: React may run the updater after the next line has moved them.
    const before = seen.current;
    const atEnd = stick.current || stood.current; // the answer the view stands on was not missed
    stood.current = false;
    seen.current = count;
    setUnseen((n) => unseenAfter(n, before, count, atEnd));
  }, [count]);
  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    stick.current = true;
    landing.current = null;
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    jumping.current = !calm;
    // The button vanishes on arrival; focus moves to the transcript so keyboard users keep their place.
    el.focus({ preventScroll: true });
    el.scrollTo({ top: el.scrollHeight, behavior: calm ? "auto" : "smooth" });
    setAtBottom(true);
    setReading(false);
    setUnseen(0);
  }, []);
  /** The owner just sent a message: show it at once (streamed output never does this, only their own send). */
  const follow = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    stick.current = true;
    landing.current = null;
    el.scrollTop = el.scrollHeight;
    setAtBottom(true);
    setReading(false);
    setUnseen(0);
  }, []);
  /** Puts the view at `where` (his old place in this chat) and keeps it there while the page settles, until he scrolls. */
  const hold = useCallback((where: (el: HTMLElement) => number | null) => {
    landing.current = { where, reading: false, at: null, until: Date.now() + LANDING_MS };
    pin();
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
  return { ref, aboveRef, onScroll, onScrollEnd, onUserScroll, atBottom, reading, unseen, jump, follow, hold };
}
