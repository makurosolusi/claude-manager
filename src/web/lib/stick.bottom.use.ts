import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createMover } from "@/lib/move.ts";
import { onPassage } from "@/lib/reading.follow.ts";
import { firstShown, isJumpKey, jumpStoppedShort, nextStick, standAt, unseenAfter } from "@/lib/stick.bottom.ts";
import { createSight } from "@/lib/stick.voice.ts";
import { onSubtitle } from "@/lib/subtitle.store.ts";

/** How long a landing answer is placed again while the page still settles (rows off screen get their real height only once drawn). */
const LANDING_MS = 1500;
/** A scroll position this close to the one just set is that one (sub-pixel rounding), not the reader's. */
const OURS_PX = 2;
/** Where the browser does not tell that a scroll is over (Safari before 26.2), it is after this long without one. */
const SETTLED_MS = 200;
/** The list whose rows move; a box without one (terminal, outside transcript) only follows. */
const CHAT_LIST = '[data-select-source="chat"]';

const chatRows = (box: HTMLElement): HTMLElement[] | null => {
  const list = box.querySelector?.(CHAT_LIST);
  return list ? (Array.from(list.children) as HTMLElement[]) : null;
};
/** The browser keeps the reader's place itself, except at the very top and where it has no scroll anchoring (Safari before 27). */
const needsPlace = (box: HTMLElement) => box.scrollTop <= 0 || !(typeof CSS !== "undefined" && CSS.supports("overflow-anchor", "auto"));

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
 *  A fresh `answer` too long for the box stands at its first line instead (`reading`) until they scroll or jump. While a voice reads a
 *  message in the box, the view goes with the voice (stick.voice.ts) until they scroll or jump. */
export function useStickToEnd(count = 0, answer: Answer | null = null) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** A smooth jump is animating: scroll events in between must not read as the reader scrolling up. */
  const jumping = useRef(false);
  const watched = useRef<{ el: HTMLElement; ro: ResizeObserver } | null>(null);
  const above = useRef<ResizeObserver | null>(null);
  const seen = useRef(count);
  const latest = useRef(count);
  latest.current = count;
  const known = useRef<string | null>(null);
  /** What is being placed (a fresh answer, or his old place), where that is now, and where the view was last put for it. */
  const landing = useRef<{ where: (el: HTMLElement) => number | null; reading: boolean; at: number | null; until: number } | null>(null);
  const stood = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [reading, setReading] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const mover = useRef<ReturnType<typeof createMover> | null>(null);
  const rowMover = (mover.current ??= createMover(() => ref.current));
  /** The view goes with the voice and returns to the end after it. */
  const [listening, setListening] = useState(false);
  const voice = useRef<ReturnType<typeof createSight> | null>(null);
  const sight = (voice.current ??= createSight({
    box: () => ref.current,
    atEnd: () => stick.current || !!landing.current?.reading,
    take: () => { stick.current = false; landing.current = null; jumping.current = false; rowMover.stop(); setAtBottom(false); setReading(false); },
    end: () => { stick.current = true; setAtBottom(true); setUnseen(0); },
    tell: setListening,
  }));
  /** Scrolled up: the first row he sees, and where it stood in the content. */
  const place = useRef<{ row: HTMLElement; top: number } | null>(null);
  const notePlace = (el: HTMLElement, rows: HTMLElement[]) => {
    const row = needsPlace(el) ? firstShown(rows, el.scrollTop, rows[0]?.offsetParent === el ? 0 : el.offsetTop) : null;
    place.current = row && { row, top: row.offsetTop };
  };
  /** After the content changed and the view was pinned: glide the rows while following, else leave the reader where he is. */
  const move = () => {
    const el = ref.current;
    const rows = el && el.clientHeight !== 0 ? chatRows(el) : null;
    if (!el || !rows) return rowMover.stop();
    if (sight.holds()) { place.current = null; return rowMover.stop(); }
    if (stick.current) {
      place.current = null;
      rowMover.settle(rows, { quiet: jumping.current || !!document.hidden });
      return;
    }
    rowMover.stop();
    if (landing.current) return;
    const held = place.current;
    const by = held && held.row.isConnected && needsPlace(el) ? held.row.offsetTop - held.top : 0;
    if (by) el.scrollTop += by;
    notePlace(el, rows);
  };
  const pin = () => {
    const el = ref.current;
    if (!el || el.clientHeight === 0 || sight.pin(el)) return;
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
    el.scrollTop = sight.height(el);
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
    if (typeof window !== "undefined" && !("onscrollend" in window)) {
      if (settle.current) clearTimeout(settle.current);
      settle.current = setTimeout(() => { settle.current = null; if (!jumping.current) sight.settled(el); }, SETTLED_MS);
    }
    if (sight.scrolled(el)) return;
    const next = nextStick({ scrollHeight: sight.height(el), scrollTop: el.scrollTop, clientHeight: el.clientHeight }, jumping.current);
    jumping.current = next.jumping;
    stick.current = next.atBottom && !sight.inRoom(el);
    setAtBottom(next.atBottom);
    if (next.atBottom) { setUnseen(0); setReading(false); }
    const rows = chatRows(el);
    if (!rows) return;
    if (next.atBottom) rowMover.read(rows);
    else { rowMover.stop(); notePlace(el, rows); }
  }, []);
  /** The browser finished its smooth scroll: whatever happened, the jump is over. */
  const onScrollEnd = useCallback(() => {
    const el = ref.current;
    // The target was measured when the jump began; streamed content may have grown since, so finish at the true end.
    if (el && jumpStoppedShort(el, jumping.current)) el.scrollTop = el.scrollHeight;
    jumping.current = false;
    onScroll();
    if (el && el.clientHeight !== 0) sight.settled(el);
  }, [onScroll]);
  /** The reader took the wheel or a finger: a running jump, or an answer still landing, is theirs to override. The voice keeps the view
   *  when a finger only taps, as on its Pause button. */
  const onUserScroll = useCallback((e?: { type: string }) => {
    jumping.current = false;
    landing.current = null;
    if (e?.type !== "touchstart") sight.leave();
  }, []);
  // Every render: new events, cards and pending sends all re-render; a no-op while the reader is scrolled up. Content that grows
  // or shrinks without a render of this component (streamed text) is caught by the observer on the box's content.
  useLayoutEffect(() => {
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
    move();
    const el = ref.current;
    if (el === (watched.current?.el ?? null) || typeof ResizeObserver !== "function") return;
    watched.current?.ro.disconnect();
    watched.current = null;
    if (!el) return;
    const ro = new ResizeObserver(() => { pin(); move(); onScroll(); });
    ro.observe(el); // the box too: a strip above the composer that opens shrinks it without changing the content
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    watched.current = { el, ro };
  });
  // `watched` is emptied too: a page shown again after being hidden observes anew, else the view stops following.
  useEffect(() => () => { watched.current?.ro.disconnect(); watched.current = null; above.current?.disconnect(); rowMover.stop(); if (settle.current) clearTimeout(settle.current); }, []);
  useEffect(() => {
    const offs = [onPassage(sight.look), onSubtitle(sight.look)];
    sight.look(); // a chat opened while one of its answers is read
    return () => offs.forEach((off) => off());
  }, []);
  useEffect(() => {
    const onHide = () => { if (document.hidden) rowMover.stop(); };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, []);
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
      if (stick.current || landing.current || sight.holds()) pin();
      else el.scrollTop += by;
    });
    above.current.observe(node);
  }, []);
  useEffect(() => {
    // Read the refs now: React may run the updater after the next line has moved them.
    const before = seen.current;
    const atEnd = stick.current || stood.current || sight.watches(); // the answer the view stands on was not missed
    stood.current = false;
    seen.current = count;
    setUnseen((n) => unseenAfter(n, before, count, atEnd));
  }, [count]);
  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    sight.toEnd(el);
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
    sight.toEnd(el);
    stick.current = true;
    landing.current = null;
    el.scrollTop = el.scrollHeight;
    setAtBottom(true);
    setReading(false);
    setUnseen(0);
  }, []);
  /** Puts the view at `where` (his old place in this chat) and keeps it there while the page settles, until he scrolls. */
  const hold = useCallback((where: (el: HTMLElement) => number | null) => {
    if (!sight.yields()) return; // he came here for what is read
    landing.current = { where, reading: false, at: null, until: Date.now() + LANDING_MS };
    seen.current = latest.current; // what is on the page as he comes back did not arrive while he was away from the end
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
  return { ref, aboveRef, onScroll, onScrollEnd, onUserScroll, atBottom: atBottom || listening, reading, unseen, jump, follow, hold };
}
