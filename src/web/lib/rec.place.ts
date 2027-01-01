import { COMPOSER_STACK_SELECTOR } from "./composer.stack.ts";
import { COMPANION_ATTR } from "./conversation.app.ts";

// Where the floating recorder stands (recording.pill.tsx): the first place, the place he dragged it to, and how it keeps off what he clicks.

export interface Size { w: number; h: number }
export interface Point { x: number; y: number }
export interface Box extends Point, Size {}
/** Something to keep off. `fixed`: it stays there (top bar, panel, chat box, robot); the rest scrolls away with the page. */
export interface Keep extends Box { fixed: boolean }
/** A remembered place, as part of the room there is (0 to 1), so it holds in a window of any size. */
export interface Fraction { fx: number; fy: number }

export const EDGE_PX = 6;
const GAP_PX = 4;
/** How finely places are tried. */
const STEP_PX = 8;
/** One arrow key press. */
const KEY_STEP_PX = 16;
const PHONE_BELOW_PX = 640;
/** Height of the top bar; on a phone the recorder starts under it. */
const TOP_BAR_PX = 48;
/** Sideways is cheaper than down: the first place is in the top bar, and only when there is no room under it. */
const DOWN_COST = 6;
/** Covering 1 px² costs as much as this many px of distance: anything free beats anything covered. */
const FIXED_COST = 1e6;
const PAGE_COST = 1e3;
const PLACE_KEY = "cm-recorder-place";

const within = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), Math.max(lo, hi));
export const clampAt = (p: Point, s: Size, win: Size): Point => ({ x: within(p.x, EDGE_PX, win.w - s.w - EDGE_PX), y: within(p.y, EDGE_PX, win.h - s.h - EDGE_PX) });

/** Top centre: in the top bar, on a phone right under it. */
export const defaultAt = (s: Size, win: Size): Point =>
  clampAt({ x: Math.round((win.w - s.w) / 2), y: win.w < PHONE_BELOW_PX ? TOP_BAR_PX + STEP_PX : Math.max(EDGE_PX, Math.round((TOP_BAR_PX - s.h) / 2)) }, s, win);

const overlap = (p: Point, s: Size, k: Box, gap: number): number =>
  Math.max(0, Math.min(p.x + s.w, k.x + k.w + gap) - Math.max(p.x, k.x - gap)) * Math.max(0, Math.min(p.y + s.h, k.y + k.h + gap) - Math.max(p.y, k.y - gap));
/** True when the recorder at `p` lies on `k`. */
export const covers = (p: Point, s: Size, k: Box): boolean => overlap(p, s, k, 0) > 0;

/** The free place nearest to `want`; with none free, the one that covers least, first of what stays in place. */
export function placeFor(want: Point, s: Size, win: Size, keep: readonly Keep[], downCost = DOWN_COST): Point {
  const start = clampAt(want, s, win);
  let best = start, bestCost = Infinity;
  const steps = (from: number, to: number, at: number) => { const out: number[] = []; for (let v = at - Math.floor((at - from) / STEP_PX) * STEP_PX; v <= to; v += STEP_PX) out.push(v); return out; };
  const xs = steps(EDGE_PX, Math.max(EDGE_PX, win.w - s.w - EDGE_PX), start.x), ys = steps(EDGE_PX, Math.max(EDGE_PX, win.h - s.h - EDGE_PX), start.y);
  for (const y of ys) for (const x of xs) {
    let cost = Math.abs(x - start.x) + Math.abs(y - start.y) * downCost;
    for (const k of keep) {
      if (cost >= bestCost) break;
      cost += overlap({ x, y }, s, k, GAP_PX) * (k.fixed ? FIXED_COST : PAGE_COST);
    }
    if (cost < bestCost) { best = { x, y }; bestCost = cost; }
  }
  return best;
}

/** One arrow key step from `at`; steps over what stays in place, and stays when there is nothing free that way. */
export function stepFree(at: Point, dx: -1 | 0 | 1, dy: -1 | 0 | 1, s: Size, win: Size, keep: readonly Keep[]): Point {
  for (let p = at; ;) {
    const next = clampAt({ x: p.x + dx * KEY_STEP_PX, y: p.y + dy * KEY_STEP_PX }, s, win);
    if (next.x === p.x && next.y === p.y) return at;
    p = next;
    if (!keep.some((k) => k.fixed && overlap(p, s, k, GAP_PX) > 0)) return p;
  }
}

// --- the remembered place

const part = (v: number, room: number): number => (room > 0 ? within((v - EDGE_PX) / room, 0, 1) : 0);
export const fractionOf = (p: Point, s: Size, win: Size): Fraction => ({ fx: part(p.x, win.w - s.w - 2 * EDGE_PX), fy: part(p.y, win.h - s.h - 2 * EDGE_PX) });
export const atOf = (f: Fraction, s: Size, win: Size): Point =>
  clampAt({ x: Math.round(EDGE_PX + f.fx * (win.w - s.w - 2 * EDGE_PX)), y: Math.round(EDGE_PX + f.fy * (win.h - s.h - 2 * EDGE_PX)) }, s, win);

const isPart = (v: unknown): v is number => typeof v === "number" && v >= 0 && v <= 1;
/** Where he put it in this browser, or null: never moved, or put back. */
export function readPlace(store?: Pick<Storage, "getItem">): Fraction | null {
  try {
    const v = JSON.parse((store ?? localStorage).getItem(PLACE_KEY) ?? "null") as Partial<Fraction> | null;
    return v && isPart(v.fx) && isPart(v.fy) ? { fx: v.fx, fy: v.fy } : null;
  } catch { return null; } // storage blocked or unreadable: the first place
}
export function writePlace(f: Fraction | null, store?: Pick<Storage, "setItem" | "removeItem">): void {
  try {
    if (f) (store ?? localStorage).setItem(PLACE_KEY, JSON.stringify(f)); else (store ?? localStorage).removeItem(PLACE_KEY);
  } catch { /* storage blocked: the place holds for this page view only */ }
}

// --- what is on the page

const CONTROLS = "a, button, summary, input, textarea, select, [contenteditable='true'], [role=button], [role=separator]";
/** Panels and dialogs: better beside than on them. */
const PANELS = "dialog[open], [role=dialog]";
/** What stays where it is while the page scrolls. */
const FIXED = `header, nav, ${PANELS}`;
/** Read as a whole: the chat's bottom block, the robot, a panel's title row (it is dragged by it), the words in a top bar and its signs of an open microphone, whose words are no button. */
const WHOLE = `${COMPOSER_STACK_SELECTOR}, [${COMPANION_ATTR}], [role=dialog] > header, header :is(h1, h2, p), [data-wake-pill], [data-talk-pill]`;

export const boxOf = (el: Element): Box => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
export const onScreen =(b: Box): boolean => b.w > 0 && b.h > 0 && b.x < innerWidth && b.y < innerHeight && b.x + b.w > 0 && b.y + b.h > 0;
/** Whether a click in the middle of `b` reaches `el`: not when it is scrolled out of its box, or behind a panel. The recorder itself (`self`) does not count. */
function reachable(el: Element, b: Box, self: Element): boolean {
  const x = within(b.x + b.w / 2, 0, innerWidth - 1), y = within(b.y + b.h / 2, 0, innerHeight - 1);
  const hit = document.elementsFromPoint(x, y).find((e) => !self.contains(e));
  return !!hit && (el.contains(hit) || hit.contains(el));
}

/**
 * What the recorder `self` keeps off now. In a full-screen view (`full`) nothing scrolls away. A place he `chose` may lie on the empty part
 * of a panel and on what scrolls by; the first place keeps off all of that.
 */
export function readKeep(self: Element, full: boolean, chose: boolean): Keep[] {
  const out: Keep[] = [];
  const add = (selector: string, fixed: (el: Element) => boolean, see: boolean) => {
    for (const el of document.querySelectorAll(selector)) {
      if (self.contains(el)) continue;
      const b = boxOf(el);
      if (onScreen(b) && (!see || reachable(el, b, self))) out.push({ ...b, fixed: fixed(el) });
    }
  };
  add(WHOLE, () => true, false);
  if (!chose) add(PANELS, () => true, false);
  add(CONTROLS, (el) => full || !!el.closest(FIXED), true);
  return chose ? out.filter((k) => k.fixed) : out;
}

/** Changes when what stays in place on the page changed: another page, a panel, a button more in the top bar, a taller chat box. Cheap enough for every second. */
export function layoutMark(self: Element): string {
  const parts: (string | number)[] = [location.hash.split("?")[0]!, innerWidth, innerHeight];
  for (const el of document.querySelectorAll(`${WHOLE}, ${PANELS}, header :is(a, button)`)) {
    if (self.contains(el)) continue;
    const b = boxOf(el);
    if (onScreen(b)) parts.push(Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h));
  }
  return parts.join();
}
