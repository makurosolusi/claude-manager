// Where he was reading in a chat, kept per chat in this browser, so coming back continues there. A place is a few rows of the chat with how
// far each stood from the top of the view: rows have no fixed height, and some have another id once the chat went to sleep.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Loaded } from "./chat.locate.ts";
import { parseHash } from "./hash.route.ts";
import { AT_BOTTOM_PX, isAtBottom } from "./stick.bottom.ts";

/** `rows`: the row at the top of the view and those before it, nearest first. `answer`: the last answer's mark then. */
export interface ChatPlace { rows: [id: string, top: number][]; answer: string | null }
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const ROWS = '[data-select-source="chat"] > li[id]';
const KEEP_ROWS = 12;
/** Earlier pages read to find the place again before the chat just opens at its end. */
const BACK_PAGES = 10;
const SAVE_MS = 300;

const placeKey = (chatId: string): string => `cm-chat-place:${chatId}`;
export function readPlace(chatId: string, store?: Store): ChatPlace | null {
  try {
    const p = JSON.parse((store ?? localStorage).getItem(placeKey(chatId)) ?? "null") as ChatPlace | null;
    return p && Array.isArray(p.rows) && p.rows.every((r) => typeof r?.[0] === "string" && typeof r[1] === "number") ? p : null;
  } catch { return null; } // storage blocked or not ours: the chat opens at its end
}
/** null = he stands at the end: nothing to come back to. */
export function savePlace(chatId: string, place: ChatPlace | null, store?: Store): void {
  try {
    const s = store ?? localStorage;
    if (place) s.setItem(placeKey(chatId), JSON.stringify(place)); else s.removeItem(placeKey(chatId));
  } catch { /* storage blocked: the chat opens at its end */ }
}

type Box = Pick<HTMLElement, "getBoundingClientRect">;
/** The place the view shows now; null when no row can name it. */
export function placeOf(box: Box, rows: readonly (Box & { id: string })[], answer: string | null): ChatPlace | null {
  const top = box.getBoundingClientRect().top;
  let first = rows.findIndex((r) => r.getBoundingClientRect().bottom > top);
  if (first < 0) first = rows.length - 1;
  const near = rows.slice(Math.max(0, first - KEEP_ROWS + 1), first + 1).reverse();
  return near.length ? { rows: near.map((r) => [r.id, Math.round(r.getBoundingClientRect().top - top)]), answer } : null;
}

/** The scroll position that shows the place again; null while no row of it is on the page, or when that is the end anyway. */
export function placeTop(place: ChatPlace, box: Box & Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">, byId: (id: string) => Box | null): number | null {
  for (const [id, top] of place.rows) {
    const row = byId(id);
    if (!row) continue;
    const at = box.scrollTop + row.getBoundingClientRect().top - box.getBoundingClientRect().top - top;
    return at < box.scrollHeight - box.clientHeight - AT_BOTTOM_PX ? Math.max(0, at) : null;
  }
  return null;
}

/** Comes back to the place unless a link names another one, or an answer came since that he has not read. */
export const comesBack = (place: ChatPlace | null, o: { linked: boolean; unread: boolean; answer: string | null }): boolean =>
  !!place && !o.linked && (!o.unread || place.answer === o.answer);

interface Scroll { ref: { current: HTMLElement | null }; hold: (where: (el: HTMLElement) => number | null) => void }
/** Keeps and restores the reading place of one chat. `ready`: its first messages are on the page. */
export function useChatPlace(chatId: string, scroll: Scroll, o: { ready: boolean; answer: string | null; unread: () => boolean; loadEarlier: () => Promise<Loaded> }): void {
  const [linked] = useState(() => parseHash(location.hash).params.has("locate"));
  const now = useRef(o);
  now.current = o;
  /** The place as he left it. `over`: this opening is settled; `held`: the view was already put there. */
  const kept = useRef<{ chat: string; place: ChatPlace | null; over: boolean; held: boolean } | null>(null);
  if (kept.current?.chat !== chatId) kept.current = { chat: chatId, place: readPlace(chatId), over: false, held: false };
  const onPage = (place: ChatPlace) => place.rows.some(([id]) => document.getElementById(id));
  const back = () => !!kept.current!.place && comesBack(kept.current!.place, { linked, unread: now.current.unread(), answer: now.current.answer });
  const restore = (place: ChatPlace) => scroll.hold((el) => placeTop(place, el, (id) => document.getElementById(id)));
  // A row of the place is already on the page: stand there before it is painted. `ready` only comes after a paint of the end.
  useLayoutEffect(() => {
    const k = kept.current!;
    if (k.over || !k.place || !scroll.ref.current || !onPage(k.place)) return;
    k.over = true;
    if (!back()) return;
    k.held = true;
    restore(k.place);
  });
  useEffect(() => {
    const box = scroll.ref.current;
    if (!o.ready || !box) return;
    let live = true;
    let keeps = false; // not before the place was found again, or opening the chat would forget it
    let last: ChatPlace | null | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const write = () => { if (timer) clearTimeout(timer); timer = null; if (last !== undefined) savePlace(chatId, last); last = undefined; };
    const onScroll = () => {
      if (!keeps || box.clientHeight === 0) return;
      last = isAtBottom(box) ? null : placeOf(box, [...document.querySelectorAll<HTMLElement>(ROWS)], now.current.answer);
      timer ??= setTimeout(write, SAVE_MS);
    };
    box.addEventListener("scroll", onScroll, { passive: true });
    const { place, held } = kept.current!;
    kept.current!.over = true;
    void (async () => {
      if (place && !held && back()) {
        for (let page = 0; live && !onPage(place) && page < BACK_PAGES; page++) {
          if ((await now.current.loadEarlier()) !== true) break;
          await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        }
        if (live && onPage(place)) restore(place);
      }
      if (!live) return;
      // Done once: the effects run again when a hidden page is shown, and that must not bring back the place it was opened at.
      kept.current!.held = true;
      keeps = true;
    })();
    return () => { live = false; box.removeEventListener("scroll", onScroll); write(); };
  }, [chatId, o.ready]);
}
