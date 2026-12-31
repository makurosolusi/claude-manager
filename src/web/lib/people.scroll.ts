import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { rowKey, theirsFrom, type ShownMessage } from "./people.text.ts";
import { nearBottom } from "./telegram.history.client.ts";

// Where a conversation stands while it changes: it opens at the first unread message, follows new ones only while the reader is at
// the bottom, and keeps its place when older ones load on top.

/** This close to the bottom counts as being there. */
const STICK_PX = 64;
/** Older messages load before the top is reached. */
const OLDER_PX = 600;
const SEEN_DELAY_MS = 250;
/** Less of the box in sight than this shows no message. */
const SIGHT_PX = 24;
/** Room left over the unread line when a conversation opens there. */
const LINE_TOP_PX = 72;
/** A date that lies over a message goes this long after his last scroll. */
const DATE_REST_MS = 1_200;
/** Its own place is this far below the start of its day (12 px margin above, 4 px below it); further down it covers something. */
const DATE_OWN_PX = 16;

const reduced = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The owner looks at this page: only then a message counts as read. */
export const looking = (): boolean => document.visibilityState === "visible" && document.hasFocus();

/** The upper and lower edge of what the owner can see of the box: cut by the window and by all it scrolls or is clipped in. */
function inSight(box: HTMLElement): { top: number; bottom: number } | null {
  let { left, right, top, bottom } = box.getBoundingClientRect();
  left = Math.max(left, 0); right = Math.min(right, innerWidth);
  top = Math.max(top, 0); bottom = Math.min(bottom, innerHeight);
  for (let el = box; el.parentElement && el.parentElement !== document.body; el = el.parentElement) {
    if (getComputedStyle(el).position === "fixed") break; // a layer over the page: only the window cuts it
    const { overflowX, overflowY } = getComputedStyle(el.parentElement);
    const by = el.parentElement.getBoundingClientRect();
    if (overflowX !== "visible") { left = Math.max(left, by.left); right = Math.min(right, by.right); }
    if (overflowY !== "visible") { top = Math.max(top, by.top); bottom = Math.min(bottom, by.bottom); }
  }
  return right - left < SIGHT_PX || bottom - top < SIGHT_PX ? null : { top, bottom };
}

export interface UnreadLine { seq: number; count: number }
/** The line for messages that came while the owner looked elsewhere: at the first of them, counting all since. */
export function lineWhileAway(messages: readonly ShownMessage[], from: number): UnreadLine | null {
  const first = messages.find((m) => !m.mine && m.seq >= from);
  return first ? { seq: first.seq, count: theirsFrom(messages, first.seq) } : null;
}

/** Marks the dates (`[data-day]`) that lie over a message while nobody scrolls: they are not drawn then. */
function restDates(box: HTMLElement, scrolling: boolean): void {
  for (const date of box.querySelectorAll<HTMLElement>("[data-day]")) {
    const over = !scrolling && !!date.parentElement && date.getBoundingClientRect().top - date.parentElement.getBoundingClientRect().top > DATE_OWN_PX;
    if (over) date.setAttribute("data-over", ""); else date.removeAttribute("data-over");
  }
}

const newestSeq = (messages: readonly ShownMessage[]): number => messages.findLast((m) => !m.local)?.seq ?? 0;

export function useChatScroll({ messages, loaded, firstUnread, unread = false, more, older, onOlder, onSeen }: {
  messages: readonly ShownMessage[]; loaded: boolean; firstUnread: number | null; /** Something is unread or marked so, also when the first such message is not known. */ unread?: boolean; more: boolean; older: boolean; onOlder: () => void; onSeen: (seq: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const height = useRef(0);
  const was = useRef<{ first: string; newest: number; mine: number } | null>(null);
  const awayFrom = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [line, setLine] = useState<UnreadLine | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  /** The newest message that was on screen; what came after it is counted on the button. */
  const [seen, setSeen] = useState(0);
  const live = useRef({ messages, firstUnread, unread, more, older, onOlder, onSeen });
  live.current = { messages, firstUnread, unread, more, older, onOlder, onSeen };

  const toBottom = useCallback((smooth = false) => {
    const el = box.current;
    if (!el) return;
    stuck.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced() ? "smooth" : "instant" });
  }, []);

  /** Notes what is on screen, and tells the other side once the owner really looks. */
  const look = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      const el = box.current;
      if (!el || !was.current || !looking()) return;
      const sight = inSight(el);
      if (!sight) return;
      const rows = el.querySelectorAll<HTMLElement>("[data-seq]");
      let at = rows.length - 1;
      while (at >= 0 && rows[at]!.getBoundingClientRect().top > sight.bottom - 16) at--;
      if (at < 0 || rows[at]!.getBoundingClientRect().bottom <= sight.top) return; // only a date or an empty place is in sight
      const { messages: list, firstUnread: from, unread: any } = live.current;
      const seq = Math.min(Number(rows[at]!.dataset.seq), newestSeq(list));
      setSeen((s) => Math.max(s, seq));
      if (seq > 0 && (any || (from !== null && seq >= from))) live.current.onSeen(seq);
    }, SEEN_DELAY_MS);
  }, []);
  const maybeOlder = useCallback(() => {
    const el = box.current;
    const l = live.current;
    if (el && was.current && l.more && !l.older && el.scrollTop < OLDER_PX) l.onOlder();
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !loaded) return;
    const first = messages[0] ? rowKey(messages[0]) : "";
    const newest = newestSeq(messages);
    const mine = messages.filter((m) => m.local).length;
    const before = was.current;
    was.current = { first, newest, mine };
    if (!before) {
      const start = firstUnread === null ? null : lineWhileAway(messages, firstUnread);
      setLine(start);
      setSeen(start ? start.seq - 1 : newest);
      // The line itself is drawn by this state change; its message is there already.
      const row = start && el.querySelector<HTMLElement>(`[data-seq="${start.seq}"]`);
      if (row) {
        el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - LINE_TOP_PX;
        stuck.current = nearBottom(el, STICK_PX);
        setAtBottom(stuck.current);
      } else toBottom();
    } else if (mine > before.mine) { // the owner wrote: always shown, and the unread line has done its work
      setLine(null);
      toBottom();
    } else {
      if (newest > before.newest && !looking() && messages.some((m) => !m.mine && m.seq > before.newest)) {
        awayFrom.current ??= before.newest + 1;
        setLine(lineWhileAway(messages, awayFrom.current));
      }
      if (stuck.current) toBottom();
      else if (first !== before.first) el.scrollTop += el.scrollHeight - height.current; // older ones went in on top
    }
    height.current = el.scrollHeight;
    look();
    maybeOlder();
  }, [messages, loaded]); // only when the messages change; the rest is read as it is then

  useEffect(() => {
    const el = box.current;
    if (!el || !inner.current || typeof ResizeObserver !== "function") return;
    // The keyboard, a growing box or a picture: the bottom stays the bottom.
    const watch = new ResizeObserver(() => { if (stuck.current && was.current) toBottom(); height.current = el.scrollHeight; });
    watch.observe(el);
    watch.observe(inner.current);
    // The page around it can scroll it away and back without a scroll in here.
    const sight = typeof IntersectionObserver === "function" ? new IntersectionObserver(look, { threshold: [0, 0.25, 0.5, 0.75, 1] }) : null;
    sight?.observe(el);
    const back = () => { if (looking()) { awayFrom.current = null; look(); } };
    addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      watch.disconnect();
      sight?.disconnect();
      removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (dateTimer.current) clearTimeout(dateTimer.current);
      dateTimer.current = null;
    };
  }, [toBottom, look, loaded]); // the box is there from the first answer on
  // Marked unread elsewhere: no message comes with that. After the effect above, whose cleanup drops a waiting look.
  useEffect(() => { if (unread && loaded) look(); }, [unread, loaded, look]);

  const onScroll = () => {
    const el = box.current;
    if (!el || !was.current) return;
    const stayed = stuck.current;
    stuck.current = nearBottom(el, STICK_PX);
    setAtBottom(stuck.current);
    // Following a new message at the bottom is not his scrolling: no date comes up for that.
    const his = !(stayed && stuck.current);
    restDates(el, his);
    if (dateTimer.current) clearTimeout(dateTimer.current);
    dateTimer.current = his ? setTimeout(() => { dateTimer.current = null; if (box.current) restDates(box.current, false); }, DATE_REST_MS) : null;
    look();
    maybeOlder();
  };
  /** Brings a message to the middle; true when it is loaded. */
  const show = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    stuck.current = false;
    el.scrollIntoView({ block: "center", behavior: reduced() ? "instant" : "smooth" });
    return true;
  };
  return { box, inner, onScroll, toBottom, show, line, atBottom, unseen: atBottom ? 0 : theirsFrom(messages, seen + 1) };
}

/** How much of an element ending at `bottom` a phone's keyboard covers. What the page keeps below the window is not covered: it scrolls into sight. */
export function coveredBelow(bottom: number, windowHeight: number, view: Pick<VisualViewport, "height" | "offsetTop" | "scale">): number {
  return view.scale > 1.01 ? 0 : Math.max(0, Math.round(Math.min(bottom, windowHeight) - (view.offsetTop + view.height)));
}

/** Lifts the element's content over a phone's keyboard, which covers the page instead of shrinking it. */
export function useAboveKeyboard(el: HTMLElement | null): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view || !el) return;
    const fit = () => {
      const covered = coveredBelow(el.getBoundingClientRect().bottom, document.documentElement.clientHeight, view);
      el.style.paddingBottom = covered > 1 ? `${covered}px` : "";
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => { view.removeEventListener("resize", fit); view.removeEventListener("scroll", fit); };
  }, [el]);
}
