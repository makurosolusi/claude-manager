// Short videos in a window beside the chat (docs/break.md). The video is a popup in the owner's own browser; only an app window
// can resize itself to make room, so a tab asks an open one, or the server for one, with a short-lived note in localStorage.
//
// No site keeps a way back to the dashboard: the popup's `opener` is cut before it goes there. That also ends our say over the
// window (`close()` does nothing then, and a site with a Cross-Origin-Opener-Policy header cuts the link anyway), so we never
// close, focus or reuse it: he closes it himself.

export const SITES = {
  youtube: { name: "YouTube Shorts", url: "https://www.youtube.com/shorts" },
  tiktok: { name: "TikTok", url: "https://www.tiktok.com/foryou" },
  instagram: { name: "Instagram", url: "https://www.instagram.com/reels/" },
  facebook: { name: "Facebook", url: "https://www.facebook.com/reel/" },
} as const;
export type BreakSite = keyof typeof SITES;
export type BreakMode = "beside" | "small";
export interface Rect { left: number; top: number; width: number; height: number }
export interface BreakState { site: BreakSite; mode: BreakMode; hidden: boolean }

const LAST_KEY = "cm-break-last";
export const ROOM_KEY = "cm-break-room";
/** How long the note for the app window counts. */
const ROOM_MS = 10_000;
/** How long an open app window has to take the note before the server is asked for one. */
const HANDOFF_MS = 500;
const BESIDE_WIDTH = 480;
const SMALL = { width: 360, height: 640 };

interface Video { opener: unknown; location: { replace(url: string): void } }
/** What this needs of `window`; tests pass their own. */
export interface BreakWindow {
  screen: { availLeft: number; availTop: number; availWidth: number; availHeight: number };
  screenX: number; screenY: number; outerWidth: number; outerHeight: number;
  localStorage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  open(url: string, name: string, features: string): Video | null;
  resizeTo(width: number, height: number): void;
  moveTo(x: number, y: number): void;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number | undefined): void;
}
const here = (): BreakWindow => window as unknown as BreakWindow;

export function breakLayout(screen: Rect, mode: BreakMode): { chat: Rect; video: Rect } {
  const width = Math.min(mode === "beside" ? BESIDE_WIDTH : SMALL.width, screen.width);
  const height = mode === "beside" ? screen.height : Math.min(SMALL.height, screen.height);
  return {
    chat: { left: screen.left, top: screen.top, width: screen.width - width, height: screen.height },
    video: { left: screen.left + screen.width - width, top: screen.top + screen.height - height, width, height },
  };
}

const layoutOn = (win: BreakWindow, mode: BreakMode) => breakLayout({ left: win.screen.availLeft, top: win.screen.availTop, width: win.screen.availWidth, height: win.screen.availHeight }, mode);

/** Size first: a window placed before it shrinks lands wrong. */
function place(win: BreakWindow, r: Rect): void {
  win.resizeTo(r.width, r.height);
  win.moveTo(r.left, r.top);
}

/** The smallest rectangle that holds both: the dashboard's old place, widened until it covers the video. */
function union(a: Rect, b: Rect): Rect {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  return { left, top, width: Math.max(a.left + a.width, b.left + b.width) - left, height: Math.max(a.top + a.height, b.top + b.height) - top };
}

let state: BreakState | null = null;
/** Where the dashboard was before it first made room; null in a tab, which never moves. */
let old: Rect | null = null;
/** A tab's wait for an app window to take its note. */
let handoff: number | undefined;
const listeners = new Set<() => void>();

export const breakState = (): BreakState | null => state;
export const subscribeBreak = (listener: () => void): (() => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
function set(next: BreakState | null): void {
  state = next;
  listeners.forEach((l) => l());
}

function read(win: BreakWindow, key: string): { site?: unknown; mode?: unknown; at?: unknown } | null {
  try {
    return JSON.parse(win.localStorage.getItem(key) ?? "null") as ReturnType<typeof read>;
  } catch (err) {
    console.warn(`video: cannot read ${key}: ${(err as Error).message}`);
    return null;
  }
}

function write(win: BreakWindow, key: string, value: object | null): void {
  try {
    if (value) win.localStorage.setItem(key, JSON.stringify(value));
    else win.localStorage.removeItem(key);
  } catch (err) {
    console.warn(`video: cannot save ${key}: ${(err as Error).message}`);
  }
}

const isSite = (v: unknown): v is BreakSite => typeof v === "string" && Object.hasOwn(SITES, v);
const isMode = (v: unknown): v is BreakMode => v === "beside" || v === "small";

/** The site and place picked last time, or null before the first pick. */
export function lastBreak(win: BreakWindow = here()): { site: BreakSite; mode: BreakMode } | null {
  const v = read(win, LAST_KEY);
  return v && isSite(v.site) && isMode(v.mode) ? { site: v.site, mode: v.mode } : null;
}

const makeRoom = (win: BreakWindow, mode: BreakMode) => {
  old ??= { left: win.screenX, top: win.screenY, width: win.outerWidth, height: win.outerHeight };
  place(win, layoutOn(win, mode).chat);
};

export interface OpenOptions {
  /** This dashboard is an app window, so it can resize itself. */
  app: boolean;
  /** This computer serves the page: the server may open an app window here. */
  local: boolean;
  /** Asks the server for the app window. */
  post: () => Promise<unknown>;
}

/** Opens the site. Call it straight from a click: the popup is asked first, or the browser blocks it. False when it did. */
export function openBreak(site: BreakSite, mode: BreakMode, { app, local, post }: OpenOptions, win: BreakWindow = here()): boolean {
  const v = layoutOn(win, mode).video;
  // Opened empty, so `opener` is cut before the site can see it.
  const video = win.open("about:blank", "_blank", `popup,left=${v.left},top=${v.top},width=${v.width},height=${v.height}`);
  if (!video) {
    console.warn(`video: the browser blocked the window for ${SITES[site].name}`);
    return false;
  }
  video.opener = null;
  video.location.replace(SITES[site].url);
  write(win, LAST_KEY, { site, mode });
  set({ site, mode, hidden: false });
  if (app) makeRoom(win, mode);
  else if (local) {
    write(win, ROOM_KEY, { at: Date.now(), mode });
    win.clearTimeout(handoff);
    // An app window that is open already takes the note at once; only when none does is one asked for.
    handoff = win.setTimeout(() => {
      if (!read(win, ROOM_KEY)) return;
      post().catch((err: unknown) => {
        write(win, ROOM_KEY, null);
        console.warn(`video: no app window for ${SITES[site].name}, so nothing makes room: ${(err as Error).message}`);
      });
    }, HANDOFF_MS);
  }
  return true;
}

/** The dashboard widens over the video. */
export function hideBreak(win: BreakWindow = here()): void {
  if (!state || !old) return;
  place(win, union(old, layoutOn(win, state.mode).video));
  set({ ...state, hidden: true });
}

/** The dashboard narrows again. */
export function showBreak(win: BreakWindow = here()): void {
  if (!state || !old) return;
  place(win, layoutOn(win, state.mode).chat);
  set({ ...state, hidden: false });
}

/** Gives the dashboard its old bounds back. */
export function endBreak(win: BreakWindow = here()): void {
  if (old) place(win, old);
  old = null;
  set(null);
}

/** In an app window: makes room for the video a tab has just opened. */
export function takeRoom(win: BreakWindow = here()): void {
  const room = read(win, ROOM_KEY);
  if (!room || typeof room.at !== "number" || Date.now() - room.at > ROOM_MS || !isMode(room.mode)) return;
  const last = lastBreak(win);
  if (!last) return;
  write(win, ROOM_KEY, null);
  makeRoom(win, room.mode);
  set({ site: last.site, mode: room.mode, hidden: false });
}
