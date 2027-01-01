// The chat's view while its manager's voice reads in it: each sentence glides to the middle of the box, until he scrolls by hand. One state
// of useStickToEnd beside "at the end" and "an answer lands", so only one thing moves the view at a time.
import { dropAsk, getPassage, takeAsk, type Passage } from "./reading.follow.ts";
import { ANSWER_MARGIN_PX } from "./stick.bottom.ts";
import { getSubtitle, lineStopped } from "./subtitle.store.ts";

/** A scroll position this close to the one aimed at is that one (sub-pixel rounding). */
const NEAR_PX = 2;
/** After he asked for the passage, another scroll to the same message (a link to it) does not count as his own hand for this long. */
const ASK_MS = 1500;
/** Room kept above a passage too tall for the box: the strip with the buttons stands there. */
const ABOVE_PX = 48 + ANSWER_MARGIN_PX;
/** Set on the box's content: room under the last message, so it can stand in the middle too (workspace.active.body.tsx). */
const ROOM = "--voice-room";

/** What the chat's scroll lends to the voice. */
export interface SightHost {
  box: () => HTMLElement | null;
  /** The view follows the end of the chat, or stands on an answer that just landed there. */
  atEnd: () => boolean;
  /** The voice has the view now. */
  take: () => void;
  /** The view is back at the end and follows it again. */
  end: () => void;
  /** Whether the view goes with the voice and returns to the end after it. */
  tell: (following: boolean) => void;
}

interface Sight { p: Passage; /** The view goes with the voice. */ on: boolean; /** It came from the end and goes back there. */ end: boolean; /** While not `on`: the passage was out of his view since. */ left: boolean; from: number; to: number | null; size: string; sure: number }

const calm = () => !!document.hidden || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);

export function createSight(host: SightHost) {
  let v: Sight | null = null;
  /** Gliding back to the end after the last sentence: where to. */
  let sink: number | null = null;
  let room = 0;

  const setRoom = (el: HTMLElement, px: number) => {
    const inner = el.firstElementChild as HTMLElement | null;
    if (px === room || !inner) return;
    room = px;
    if (px) inner.style.setProperty(ROOM, `${px}px`);
    else inner.style.removeProperty(ROOM);
  };
  /** The height of the chat without that room. */
  const height = (el: HTMLElement) => Math.max(el.clientHeight, el.scrollHeight - room);
  const endOf = (el: HTMLElement) => height(el) - el.clientHeight;
  const sizeOf = (el: HTMLElement) => `${el.scrollHeight} ${el.clientHeight}`;
  const scroll = (el: HTMLElement, top: number, glide: boolean) => { if (glide && !calm()) el.scrollTo({ top, behavior: "smooth" }); else el.scrollTop = top; };

  const rectOf = (p: Passage) => p.at() ?? p.row.getBoundingClientRect();
  const visible = (el: HTMLElement, p: Passage) => {
    const r = rectOf(p), top = el.getBoundingClientRect().top;
    return r.bottom > top && r.top < top + el.clientHeight;
  };
  /** Puts the passage in the middle; one not found in its message only brings a message on screen that is not there. */
  const place = (el: HTMLElement, s: Sight, glide: boolean) => {
    if (!s.p.row.isConnected || (!s.p.at() && visible(el, s.p))) { s.to ??= s.from = el.scrollTop; return; }
    const r = rectOf(s.p), top = r.top - el.getBoundingClientRect().top + el.scrollTop, tall = !s.p.at() || r.height > el.clientHeight - 2 * ABOVE_PX;
    const want = Math.max(0, Math.round(tall ? top - ABOVE_PX : top + r.height / 2 - el.clientHeight / 2));
    if (s.to !== null && Math.abs(want - s.to) <= NEAR_PX && s.size === sizeOf(el)) return;
    setRoom(el, Math.max(0, want - endOf(el)));
    const short = want - (el.scrollHeight - el.clientHeight); // a chat that does not fill its box takes up the first part of the room
    if (room && short > 0) setRoom(el, room + short);
    const to = Math.min(want, el.scrollHeight - el.clientHeight);
    const same = s.to !== null && Math.abs(to - s.to) <= NEAR_PX;
    s.size = sizeOf(el);
    if (same && Math.abs(el.scrollTop - to) > NEAR_PX && glide) return; // on its way there
    s.from = el.scrollTop;
    s.to = to;
    if (Math.abs(el.scrollTop - to) > NEAR_PX) scroll(el, to, glide);
    if (Math.abs(el.scrollTop - to) <= NEAR_PX) s.from = to;
  };
  const gliding = (s: Sight) => s.from !== s.to;
  const start = (el: HTMLElement, s: Sight) => {
    s.on = true;
    s.left = false;
    s.to = null;
    host.take();
    host.tell(s.end);
    place(el, s, true);
  };
  const back = (el: HTMLElement) => { sink = null; setRoom(el, 0); host.tell(false); host.end(); };
  /** To the end of the chat, gently: the room under it is taken away only once nothing of it shows. */
  const goBack = (el: HTMLElement) => {
    sink = endOf(el);
    scroll(el, sink, true);
    if (Math.abs(el.scrollTop - sink) <= NEAR_PX) back(el);
  };
  const finish = () => {
    const el = host.box(), was = v;
    v = null;
    if (!was) return;
    if (!el || el.clientHeight === 0) { if (el) setRoom(el, 0); host.tell(false); return; }
    const far = endOf(el) - el.scrollTop;
    const inRoom = room > 0 && far < -NEAR_PX;
    if (inRoom || (was.on && ((was.end && !lineStopped() && far <= el.clientHeight) || Math.abs(far) <= NEAR_PX))) return goBack(el);
    setRoom(el, 0);
    host.tell(false);
  };
  const leave = () => {
    sink = null;
    if (v?.on) { v.on = false; v.left = false; v.sure = 0; }
    host.tell(false);
  };

  return {
    /** The voice (or the way back to the end after it) has the view. */
    holds: (): boolean => !!v?.on || sink !== null,
    /** The view follows the voice and returns to the end after it: nothing new is missed. */
    watches: (): boolean => !!v?.on && v.end,
    height,
    /** A new sentence, an end, or he asked for the passage. */
    look(): void {
      const el = host.box(), p = getPassage(), cur = getSubtitle().cur;
      if (!cur || (v && cur.managerId !== v.p.managerId)) finish();
      if (!el || el.clientHeight === 0 || !cur || !p || p.managerId !== cur.managerId || !el.contains(p.row)) return;
      const ask = takeAsk(p.msgId);
      if (!v || v.p.turn !== p.turn) {
        const atEnd = host.atEnd() || sink !== null || !!(v?.on && v.end);
        const on = ask || !!v?.on || atEnd || visible(el, p);
        sink = null;
        v = { p, on, end: atEnd && (!ask || p.row.dataset.last !== undefined), left: false, from: 0, to: null, size: "", sure: 0 };
        if (ask) v.sure = Date.now() + ASK_MS;
        if (on) start(el, v);
        return;
      }
      const s = v, next = s.p !== p;
      s.p = p;
      if (ask) s.sure = Date.now() + ASK_MS;
      if (ask && !s.on) start(el, s);
      else if (s.on) { if (next || ask) s.size = ""; place(el, s, true); }
      else if (!visible(el, p)) s.left = true;
    },
    /** The content or the box changed. True when the view is the voice's. */
    pin(el: HTMLElement): boolean {
      if (v?.on) { place(el, v, gliding(v)); return true; }
      if (sink === null) return false;
      if (Math.abs(endOf(el) - sink) > NEAR_PX) goBack(el);
      return true;
    },
    /** The view moved. True when that was the voice, false when it was him. */
    scrolled(el: HTMLElement): boolean {
      const at = el.scrollTop;
      if (sink !== null) { if (Math.abs(at - sink) <= NEAR_PX) back(el); return true; }
      if (v?.on && v.to !== null) {
        if (Math.abs(at - v.to) <= NEAR_PX) { v.from = v.to; return true; }
        if (at >= Math.min(v.from, v.to) - NEAR_PX && at <= Math.max(v.from, v.to) + NEAR_PX) return true;
        if (Date.now() < v.sure || v.size !== sizeOf(el)) { v.to = null; place(el, v, false); return true; }
        leave();
      }
      if (v && !v.on && !visible(el, v.p)) v.left = true;
      if (room && at <= endOf(el)) setRoom(el, 0);
      return false;
    },
    /** True while the view stands in the room under the last message: that is not the end. */
    inRoom: (el: HTMLElement): boolean => room > 0 && el.scrollTop > endOf(el) + NEAR_PX,
    /** A scroll is over: back at the passage after he was away from it, the view goes with the voice again. */
    settled(el: HTMLElement): void {
      if (sink !== null) { el.scrollTop = sink; back(el); }
      else if (v && !v.on && v.left && v.p.row.isConnected && visible(el, v.p)) start(el, v);
    },
    /** His own hand: the view is his. */
    leave(): void { dropAsk(); leave(); },
    /** His old place comes back; not while he just asked for what is read. */
    yields(): boolean { if (v?.on && v.p.row.isConnected && Date.now() < v.sure) return false; leave(); return true; },
    /** He goes to the end himself. */
    toEnd(el: HTMLElement): void { leave(); if (v) v.left = false; setRoom(el, 0); },
  };
}
