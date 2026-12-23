// Short videos (docs/break.md): in the right-hand panel (video.widget.ts), or here in a small window, a popup in the
// owner's own browser. Only an app window can resize itself to make room; in a tab the video just opens at the right edge
// of the screen.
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
/** Where the video opens. */
export type BreakMode = "panel" | "small";
export interface Rect { left: number; top: number; width: number; height: number }
/** The small window that is open. */
export interface BreakState { site: BreakSite; hidden: boolean }

const LAST_KEY = "cm-break-last";
/** A tab's window: as wide as this, the full height of the screen. */
const TALL_WIDTH = 480;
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
}
const here = (): BreakWindow => window as unknown as BreakWindow;

export function breakLayout(screen: Rect, tall: boolean): { chat: Rect; video: Rect } {
  const width = Math.min(tall ? TALL_WIDTH : SMALL.width, screen.width);
  const height = tall ? screen.height : Math.min(SMALL.height, screen.height);
  return {
    chat: { left: screen.left, top: screen.top, width: screen.width - width, height: screen.height },
    video: { left: screen.left + screen.width - width, top: screen.top + screen.height - height, width, height },
  };
}

const layoutOn = (win: BreakWindow, tall: boolean) => breakLayout({ left: win.screen.availLeft, top: win.screen.availTop, width: win.screen.availWidth, height: win.screen.availHeight }, tall);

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
const listeners = new Set<() => void>();

export const breakState = (): BreakState | null => state;
export const subscribeBreak = (listener: () => void): (() => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
function set(next: BreakState | null): void {
  state = next;
  listeners.forEach((l) => l());
}

function read(win: BreakWindow, key: string): { site?: unknown; mode?: unknown } | null {
  try {
    return JSON.parse(win.localStorage.getItem(key) ?? "null") as ReturnType<typeof read>;
  } catch (err) {
    console.warn(`video: cannot read ${key}: ${(err as Error).message}`);
    return null;
  }
}

/** Remembers the site and place for the next click. */
export function rememberBreak(site: BreakSite, mode: BreakMode, win: BreakWindow = here()): void {
  try {
    win.localStorage.setItem(LAST_KEY, JSON.stringify({ site, mode }));
  } catch (err) {
    console.warn(`video: cannot save ${LAST_KEY}: ${(err as Error).message}`);
  }
}

const isSite = (v: unknown): v is BreakSite => typeof v === "string" && Object.hasOwn(SITES, v);

/** The site and place picked last time, or null before the first pick. "beside" is what the panel was before. */
export function lastBreak(win: BreakWindow = here()): { site: BreakSite; mode: BreakMode } | null {
  const v = read(win, LAST_KEY);
  if (!v || !isSite(v.site)) return null;
  if (v.mode === "small") return { site: v.site, mode: "small" };
  return v.mode === "panel" || v.mode === "beside" ? { site: v.site, mode: "panel" } : null;
}

const makeRoom = (win: BreakWindow) => {
  old ??= { left: win.screenX, top: win.screenY, width: win.outerWidth, height: win.outerHeight };
  place(win, layoutOn(win, false).chat);
};

/** Opens the site in its own window. Call it straight from a click: the popup is asked first, or the browser blocks it.
 *  False when it did. `app`: this dashboard is an app window, so it can resize itself; a tab's video takes the full height. */
export function openBreak(site: BreakSite, app: boolean, win: BreakWindow = here()): boolean {
  const v = layoutOn(win, !app).video;
  // Opened empty, so `opener` is cut before the site can see it.
  const video = win.open("about:blank", "_blank", `popup,left=${v.left},top=${v.top},width=${v.width},height=${v.height}`);
  if (!video) {
    console.warn(`video: the browser blocked the window for ${SITES[site].name}`);
    return false;
  }
  video.opener = null;
  video.location.replace(SITES[site].url);
  rememberBreak(site, "small", win);
  set({ site, hidden: false });
  if (app) makeRoom(win);
  return true;
}

/** The dashboard widens over the video. */
export function hideBreak(win: BreakWindow = here()): void {
  if (!state || !old) return;
  place(win, union(old, layoutOn(win, false).video));
  set({ ...state, hidden: true });
}

/** The dashboard narrows again. */
export function showBreak(win: BreakWindow = here()): void {
  if (!state || !old) return;
  place(win, layoutOn(win, false).chat);
  set({ ...state, hidden: false });
}

/** Gives the dashboard its old bounds back. */
export function endBreak(win: BreakWindow = here()): void {
  if (old) place(win, old);
  old = null;
  set(null);
}
