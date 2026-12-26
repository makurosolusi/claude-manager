// Where the page was scrolled to, over a reload. A page's own scrolling boxes keep their place themselves.

/** sessionStorage: the hash route and scroll position to come back to. */
export const SCROLL_KEY = "cm.build.scroll";
/** What is read after the first draw can still make the page higher. */
const RETRIES_MS = [300, 1000];
const HIS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">;
interface Place { hash: string; y: number }

/** Throws when the storage is full or blocked. */
export const saveScroll = (storage: Box | null, place: Place): void => storage?.setItem(SCROLL_KEY, JSON.stringify(place));

/** The scroll position saved before a reload for this same hash route, consumed once; null when there is none. */
export function takeScroll(storage: Box | null, hash: string): number | null {
  try {
    const raw = storage?.getItem(SCROLL_KEY);
    if (!raw) return null;
    storage?.removeItem(SCROLL_KEY);
    const saved = JSON.parse(raw) as Partial<Place>;
    return saved.hash === hash && typeof saved.y === "number" ? saved.y : null;
  } catch {
    return null; // a damaged entry or blocked storage: the scroll position is simply dropped
  }
}

/** Remembers the place as the page is left. */
export function keepScroll(): void {
  try {
    saveScroll(window.sessionStorage, { hash: location.hash, y: window.scrollY });
  } catch (err) {
    console.warn(`scroll: remembering the place failed: ${String(err)}`);
  }
}

/** Puts the page back where it was left. Call it in a layout effect, before the first paint; it does so once per page load. */
export function restoreScroll(): void {
  let box: Box | null = null;
  try { box = window.sessionStorage; } catch { return; } // blocked storage: nothing was saved
  const { hash } = location;
  const y = takeScroll(box, hash);
  if (!y) return;
  window.scrollTo(0, y);
  let his = false;
  const moved = () => { his = true; };
  for (const type of HIS) window.addEventListener(type, moved, { capture: true, passive: true, once: true });
  for (const ms of RETRIES_MS) setTimeout(() => { if (!his && location.hash === hash) window.scrollTo(0, y); }, ms);
}
