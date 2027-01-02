import { useCallback, useEffect, useState } from "react";
import { parseHash, withParams } from "@/lib/hash.route.ts";
import { onVideoShow } from "@/lib/video.widget.ts";
import { words } from "../../lang/lang.ts";

/** Chat column: the reading width, centered in the space the dock leaves. Wide blocks (tool groups, code, diffs, cards) use all of it. */
export const CHAT_COLUMN = "mx-auto w-full max-w-[760px] px-4";
/** On a phone, what stands over the conversation or over the message box gives up its height long before the box does, and scrolls inside itself. */
export const PHONE_GIVES = "max-sm:min-h-0 max-sm:shrink-[999]! max-sm:overflow-y-auto";
/** On the chat's scroll content: the words of an answer (`Prose`, found by its line height) stop at about 75 letters; code, tables and cards keep the column. */
export const READING_LINES = String.raw`[&_div.leading-\[1\.7\]>:is(p,ul,ol,blockquote,h1,h2,h3,h4,h5,h6)]:max-w-[34rem]`;
/** Width of the gutter dock until he drags it, in px: room for two columns of tiles. */
export const DOCK_PX = 340;
/** Narrowest the chat may get beside a docked dock, in px; the dock shrinks (down to its 240 px minimum) before the chat goes below this. */
export const CHAT_MIN_PX = 500;
/**
 * Chat area width from which the dock sits beside the chat: the narrowest chat plus the narrowest dock (240 px). It was 1040
 * (a 760 px column plus the 280 px dock), so a laptop at 100% zoom (1280-1512 px minus the sidebar and chats pane) got the drawer.
 */
export const DOCK_MIN_AREA = CHAT_MIN_PX + 240;
/** localStorage key of the docked dock's open/closed choice. */
export const DOCK_KEY = "cm-workspace-work-dock";
/** localStorage key of the collapsed dock cards (comma list of card ids). */
export const DOCK_CARDS_KEY = "cm-workspace-dock-cards";
/** localStorage key of the tiles he opened (comma list of card ids); tiles start closed. */
export const DOCK_OPEN_KEY = "cm-workspace-dock-open";
export function readOpenTiles(): DockCardId[] {
  try { return (localStorage.getItem(DOCK_OPEN_KEY) ?? "").split(",").filter((id): id is DockCardId => (DOCK_CARD_IDS as readonly string[]).includes(id)); } catch { return []; } // storage blocked: all closed
}
export function writeOpenTiles(ids: readonly DockCardId[]): void {
  try { localStorage.setItem(DOCK_OPEN_KEY, ids.join(",")); } catch { /* storage blocked: not remembered */ }
}
/** DOM id of the dock (the status line's `aria-controls`). */
export const DOCK_ID = "chat-dock";
/** DOM id of the Work board opened from the chat. */
export const WORK_BOARD_ID = "work-board";
/**
 * The Overview's widgets (the dock's cards) in their default order, top to bottom: the registry a new widget joins. What needs the
 * owner first, what happened while he was away, then what happens now, what comes next, people, and the rest. One with nothing to say is a closed line
 * (workspace.dock.rule.ts). A saved order wins; a widget it lacks joins at the end, but `needs` at the top with `since` after it, `connection` after `since`, `machine` after `connection`, and `requests` above `work` (workspace.dock.order.ts).
 */
export const DOCK_CARD_IDS = ["video", "needs","since", "connection", "machine", "requests", "work", "now", "terminal", "coming", "people", "browser", "files", "notes", "telegram", "learning"] as const;
export type DockCardId = (typeof DOCK_CARD_IDS)[number];
/** What Customize widgets lists and can hide: the line about this chat in the column's head, then the cards. */
export const DOCK_ITEM_IDS = ["session", ...DOCK_CARD_IDS] as const;
export type DockItemId = (typeof DOCK_ITEM_IDS)[number];
/** The title each widget carries (its card, its expanded layer and its row in Customize widgets). */
export const dockTitles = words(
  {
    session: "This chat", video: "Video", needs:"Needs you", since: "Since you left", connection: "Connection", machine: "Machine", work: "Tasks", requests: "My requests", now: "Working now", terminal: "Terminal", coming: "Reminders", people: "People",
    browser: "Browser", files: "Results", notes: "Notes", telegram: "Messages", learning: "Learning",
  },
  {
    session: "Chat ini", video: "Video", needs: "Menunggu Anda", since: "Sejak pergi", connection: "Koneksi", machine: "Mesin", work: "Tasks", requests: "My requests", now: "Sedang berjalan", terminal: "Terminal", coming: "Reminders", people: "People",
    browser: "Browser", files: "Results", notes: "Notes", telegram: "Pesan", learning: "Learning",
  },
);
/** The English titles; what is drawn takes `dockTitles()`. */
export const DOCK_CARD_TITLES: Record<DockItemId, string> = dockTitles("en");
/** Cards made of older ones: storage may still name the parts. */
export const DOCK_MERGED: Partial<Record<DockItemId, readonly string[]>> = { now: ["running", "team"], coming: ["reminders", "jobs"], people: ["threads", "contacts"] };
/** The ids of `all` a stored list names; a merged card only when the list names every part of it. */
export const storedIds = <T extends DockItemId>(stored: readonly string[], all: readonly T[]): T[] =>
  all.filter((id) => stored.includes(id) || (DOCK_MERGED[id]?.every((part) => stored.includes(part)) ?? false));

/** True when the chat area (px) is wide enough to put the dock beside the chat. */
export const dockFits = (areaWidth: number) => areaWidth >= DOCK_MIN_AREA;

/** The remembered choice: open unless the stored value is exactly "closed" (junk, missing or blocked storage means open). */
export function readDockPref(): boolean {
  try { return localStorage.getItem(DOCK_KEY) !== "closed"; } catch { return true; }
}

/** Saves the open/closed choice; blocked storage only loses the memory, the choice holds for this page view. */
export function writeDockPref(open: boolean) {
  try { localStorage.setItem(DOCK_KEY, open ? "open" : "closed"); } catch { /* storage blocked: not remembered */ }
}

/** The remembered collapsed cards; junk entries are dropped, missing or blocked storage means all open. */
export function readCollapsed(): DockCardId[] {
  try {
    return storedIds((localStorage.getItem(DOCK_CARDS_KEY) ?? "").split(","), DOCK_CARD_IDS);
  } catch { return []; }
}

/** Saves the collapsed cards; blocked storage only loses the memory. */
export function writeCollapsed(ids: readonly DockCardId[]) {
  try { localStorage.setItem(DOCK_CARDS_KEY, ids.join(",")); } catch { /* storage blocked: not remembered */ }
  notifyDockPrefs();
}

/** Fired on `window` when the Overview's hidden or collapsed widgets change, so the rest of the page can follow (the chat's team strip). */
export const DOCK_PREFS_EVENT = "cm-dock-prefs";
export const notifyDockPrefs = () => { if (typeof window !== "undefined") window.dispatchEvent(new Event(DOCK_PREFS_EVENT)); };

/** What shows: a docked dock follows the remembered choice, the drawer (chat too narrow) follows this view's own choice. */
export const dockVisible = (fits: boolean, pref: boolean, drawer: boolean) => (fits ? pref : drawer);

const wantsBoard = () => parseHash(location.hash).params.get("board") === "1";

/** Reports the element's width now and at every resize; returns the stop function. No observer support: only the first reading. */
export function watchWidth(el: Pick<HTMLElement, "clientWidth">, onWidth: (px: number) => void, Observer: typeof ResizeObserver | undefined = globalThis.ResizeObserver): () => void {
  const measure = () => onWidth(el.clientWidth);
  measure();
  if (!Observer) return () => {};
  const ro = new Observer(measure);
  ro.observe(el as Element);
  return () => ro.disconnect();
}

/** What the Overview is asked to bring up: Working now (its own button), or the card a link names; `card` is null when it names none there is. */
export interface DockAsk { card: DockCardId | null; link: boolean }
const WORKING_NOW: DockAsk = { card: "now", link: false };

/** The page and chat the address is on. */
const addressChat = () => { const { path, params } = parseHash(location.hash); return `${path}?${params.get("chat") ?? ""}`; };

/** The `?card=` of the page's link, removed from the address so a reload or Back does not open it again; null without one. */
function takeCardParam(): DockAsk | null {
  const route = parseHash(location.hash);
  const card = route.params.get("card");
  if (card === null) return null;
  history.replaceState(history.state, "", withParams(route, { card: undefined }));
  return { card: DOCK_CARD_IDS.find((id) => id === card) ?? null, link: true };
}

/**
 * The dock's place: beside the chat when the measured element is wide enough (open/closed remembered), otherwise a drawer
 * that starts closed. `?board=1` opens the Work board, also on a hash change within the same chat; `?card=<id>` opens the Overview at that card.
 * Put the returned `layoutRef` on the element: a callback ref, because that element mounts only after the chat has
 * loaded (earlier renders return a skeleton), so a ref object read in a mount effect would measure nothing, once.
 * `focus` is there from an explicit status-line or Activity action, or a link, until the dock has moved the focus (`focused`); a plain remount never steals it.
 */
export function useChatDock() {
  const [layout, layoutRef] = useState<HTMLElement | null>(null);
  // Null until the chat has loaded and was measured: a link's card waits for it.
  const [measured, setFits] = useState<boolean | null>(null);
  const fits = measured === true;
  const [pref, setPref] = useState(readDockPref);
  const [drawer, setDrawer] = useState(false);
  const [board, setBoard] = useState(wantsBoard);
  const [focus, setFocus] = useState<DockAsk | null>(null);
  useEffect(() => (layout ? watchWidth(layout, (px) => setFits(dockFits(px))) : undefined), [layout]);
  useEffect(() => {
    const onHash = () => { if (wantsBoard()) setBoard(true); };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const set = useCallback((next: boolean) => {
    if (fits) { setPref(next); writeDockPref(next); } else setDrawer(next);
  }, [fits]);
  const focused = useCallback(() => setFocus(null), []);
  // The owner asked for the video: the panel opens, and nothing else sits where the Overview goes.
  useEffect(() => onVideoShow(() => { set(true); setBoard(false); }), [set]);
  // A link to a card: on a fresh page once there is room to judge, later at every press. A link to another chat is left to that one.
  useEffect(() => {
    if (measured === null) return;
    const here = addressChat();
    const take = () => {
      const ask = addressChat() === here ? takeCardParam() : null;
      if (!ask) return;
      set(true);
      setBoard(false); // also when the address has `board=1`
      setFocus(ask);
    };
    take();
    addEventListener("hashchange", take);
    return () => removeEventListener("hashchange", take);
  }, [measured, set]);
  const open = dockVisible(fits, pref, drawer);
  return {
    layoutRef, docked: fits, open, drawerOpen: !fits && drawer, focus, focused, board, setBoard,
    /** Opens the Work board; the drawer steps aside first (a modal dialog would sit over it). */
    openBoard: () => { setDrawer(false); setBoard(true); },
    // Only the docked column jumps to Working now: the phone drawer opens at its top, where what needs the owner is.
    toggle: () => { if (!open && fits) setFocus(WORKING_NOW); set(!open); }, close: () => set(false),
  };
}
