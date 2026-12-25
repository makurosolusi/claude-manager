// Shared motion (docs/ux.md §6): rows that moved glide from where they were, new ones fade in, a hero flies from where it came from.
// Transform and opacity only, and layout is never animated: the DOM and the scroll position are already final when a glide starts.

/** A move this small (about one line of text) stays instant. */
export const MIN_GLIDE_PX = 28;
/** Text being written that grows by at most this much at once (about three lines) is followed line by line. */
const TEXT_STEP_PX = 3 * MIN_GLIDE_PX;
const RISE_PX = 8;
const ORIGIN_MS = 1000;
/** The blinking caret of text being written (StreamCaret): streamed text never fades. */
export const STREAM_CARET = "span.bg-foreground\\/70";

/** The duration of a motion token in ms; 0 (reduced motion, or no page) means no animation. */
function motionMs(token: "--motion-enter" | "--motion-layout"): number {
  if (typeof getComputedStyle !== "function" || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches)) return 0;
  const [, n, unit] = /([\d.]+)\s*(ms|s)/.exec(getComputedStyle(document.documentElement).getPropertyValue(token)) ?? [];
  return n ? Number(n) * (unit === "s" ? 1000 : 1) : 0;
}
const easing = (): string => getComputedStyle(document.documentElement).getPropertyValue("--ease-out-quick").trim() || "ease-out";

interface Seen { row: HTMLElement; key: string | null; named: boolean; y: number; h: number; streamed: boolean }

/** Moves the rows of one list. `box` is the scroll box they are read in; without it they are measured where they stand in the page.
 *  `read` records where the visible rows are, `settle` glides them from that record to where they are now. */
export function createMover(box?: () => HTMLElement | null) {
  let seen = new Map<HTMLElement, Seen>();
  let width = 0;
  const running = new Map<HTMLElement, { anim: Animation; from: number }>();
  let clipped: { list: HTMLElement; was: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let until = 0;

  const finish = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    until = 0;
    for (const { anim } of running.values()) anim.cancel();
    running.clear();
    if (clipped) clipped.list.style.overflowY = clipped.was;
    clipped = null;
  };

  /** The rows on screen (and any recorded before), in order, walked back from the end so nothing above the view is measured. */
  const measure = (rows: ArrayLike<HTMLElement>): Seen[] | null => {
    const view = box?.() ?? null;
    if (box && (!view || view.clientHeight === 0)) return null;
    const top = view ? view.getBoundingClientRect().top : 0;
    const byKey = new Set([...seen.values()].map((s) => s.key));
    const out: Seen[] = [];
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!;
      const key = row.getAttribute("data-move");
      const y = row.offsetTop + (view ? top - view.scrollTop - (row.offsetParent === view ? 0 : view.offsetTop) : 0);
      const h = row.offsetHeight;
      if (view && y + h < top && !seen.has(row) && !(key && byKey.has(key))) break;
      out.push({ row, key, named: !!(key || row.id), y, h, streamed: !!row.querySelector(STREAM_CARET) });
    }
    return out.reverse();
  };

  const record = (now: Seen[] | null) => {
    seen = new Map(now?.map((s) => [s.row, s]));
    width = box?.()?.clientWidth ?? 0;
  };

  const start = (row: HTMLElement, frames: Keyframe[], ms: number, from: number) => {
    const list = box && row.parentElement;
    // Without the clip a row translated past the end makes the box taller, and the pin to the end overshoots.
    if (list && !clipped) { clipped = { list, was: list.style.overflowY }; list.style.overflowY = "clip"; }
    running.get(row)?.anim.cancel();
    running.set(row, { anim: row.animate(frames, { duration: ms, easing: easing() }), from });
    until = Math.max(until, Date.now() + ms);
    if (timer) clearTimeout(timer);
    timer = setTimeout(finish, until - Date.now() + 50);
  };

  /** How far a running glide still holds `row` from its place. */
  const offset = (row: HTMLElement) => {
    const r = running.get(row);
    return r ? r.from * (1 - (r.anim.effect?.getComputedTiming().progress ?? 1)) : 0;
  };

  return {
    read(rows: ArrayLike<HTMLElement>): void {
      record(measure(rows));
    },
    /** `quiet`: only record. */
    settle(rows: ArrayLike<HTMLElement>, o: { quiet: boolean }): void {
      const now = measure(rows);
      const before = seen;
      const reflowed = (box?.()?.clientWidth ?? 0) !== width;
      record(now);
      const glide = motionMs("--motion-layout");
      if (!now || o.quiet || reflowed || before.size === 0 || !glide) return;
      const keyed = new Map([...before.values()].flatMap((s) => (s.key ? [[s.key, s] as const] : [])));
      const pairs = now.map((s) => ({ s, old: before.get(s.row) ?? (s.key ? keyed.get(s.key) : undefined) }));
      const present = new Set(Array.from(rows));
      const keys = new Set(now.map((s) => s.key));
      const gone = [...before.values()].filter((s) => !present.has(s.row) && !(s.key && keys.has(s.key)));
      const known = pairs.findIndex((p) => p.old);
      // Earlier history is new too, but messages that were already there follow it.
      const lastNamed = pairs.findLastIndex((p) => p.old && p.s.named);
      const fresh = known < 0 ? [] : pairs.filter((p, i) => !p.old && i > known && i > lastNamed).map((p) => p.s);
      const grown = pairs.flatMap(({ s, old }) => (old && s.h > old.h ? [{ s, by: s.h - old.h }] : []));
      const otherChange = fresh.length > 0 || gone.length > 0 || pairs.some((p) => p.old && (p.old.row !== p.s.row || p.s.h < p.old.h));
      // Only text being written grew: following it stays instant. A block that arrives in a row (cards, tool steps) glides.
      if (grown.length > 0 && !otherChange && grown.every(({ s, by }) => s.streamed && by <= TEXT_STEP_PX)) return;
      const limit = box?.()?.clientHeight ?? rows[0]?.parentElement?.clientHeight ?? Infinity;
      for (const { s, old } of pairs) {
        if (!old) continue;
        const by = old.y - s.y;
        const held = offset(old.row);
        if (Math.abs(by) <= MIN_GLIDE_PX && !(held && old.row !== s.row)) continue;
        const from = by + held;
        if (Math.abs(from) > limit) { running.get(old.row)?.anim.cancel(); running.delete(old.row); continue; }
        start(s.row, [{ transform: `translateY(${from}px)` }, { transform: "translateY(0px)" }], glide, from);
      }
      const enter = motionMs("--motion-enter");
      // More new rows than the view holds is a page of history, and the finished form of streamed text was read already.
      if (!enter || gone.some((s) => s.streamed) || fresh.reduce((sum, s) => sum + s.h, 0) > limit) return;
      for (const s of fresh) if (!s.streamed) start(s.row, [{ opacity: 0, transform: `translateY(${RISE_PX}px)` }, { opacity: 1, transform: "translateY(0px)" }], enter, 0);
    },
    /** Ends every running motion at once and forgets the record. */
    stop(): void {
      finish();
      seen = new Map();
    },
  };
}

/** `el`, just drawn, comes in from slightly above. */
export function fadeIn(el: HTMLElement): void {
  const ms = motionMs("--motion-enter");
  if (ms) el.animate([{ opacity: 0, transform: `translateY(${-RISE_PX}px)` }, { opacity: 1, transform: "translateY(0px)" }], { duration: ms, easing: easing() });
}

/** Fades `el` out before it is removed, and holds it unseen until then; null when nothing moves. */
export function fadeOut(el: HTMLElement): Animation | null {
  const ms = motionMs("--motion-enter");
  return ms ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: easing(), fill: "forwards" }) : null;
}

/** `el` flies from the rect `from` to where it stands; `scale` also grows it from that rect's width. */
export function flyFrom(el: HTMLElement, from: DOMRect | null, o: { scale?: boolean } = {}): void {
  const ms = from ? motionMs("--motion-layout") : 0;
  if (!from || !ms) return;
  const to = el.getBoundingClientRect();
  if (!to.width) return;
  const scale = o.scale ? ` scale(${from.width / to.width})` : "";
  el.animate([{ transformOrigin: "0 0", transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)${scale}` }, { transformOrigin: "0 0", transform: "none" }], { duration: ms, easing: easing() });
}

/** Where `el` can be seen, to fly from: null when it is not drawn, off screen, or scrolled out of a box around it. */
export function shownRect(el: Element | null | undefined): DOMRect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  let top = 0, left = 0, bottom = innerHeight, right = innerWidth;
  for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowY)) continue;
    const c = p.getBoundingClientRect();
    top = Math.max(top, c.top);
    left = Math.max(left, c.left);
    bottom = Math.min(bottom, c.bottom);
    right = Math.min(right, c.right);
  }
  return r.bottom > top && r.top < bottom && r.right > left && r.left < right ? r : null;
}

const origins = new Map<string, { rect: DOMRect; until: number }>();
/** Remembers where something is about to leave from, for the place that draws it next. */
export function setOrigin(name: string, rect: DOMRect): void {
  origins.set(name, { rect, until: Date.now() + ORIGIN_MS });
}
export function takeOrigin(name: string): DOMRect | null {
  const origin = origins.get(name);
  origins.delete(name);
  return origin && Date.now() <= origin.until ? origin.rect : null;
}
