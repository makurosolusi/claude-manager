import type { ViewBoot } from "../../server/view.boot.ts";
import { identityOf } from "./api.client.ts";
import { heldEntries, type Entry } from "./api.store.ts";
import { tabData } from "./view.tab.allow.ts";

// The copy of this tab (docs/plans/chat-keeps.md, 2A): what the page holds is written to sessionStorage when the page is left and
// read back before the first draw, so a reload is drawn filled. It ends with the tab. Storage that is missing, blocked or full only
// costs that head start.

/** The server's VIEW_DB: the pair page (gate.pages.ts) removes the copy under this name. */
export const TAB_KEY = "cm-view";
/** localStorage: when a view was last cleared, for a tab that was asleep then. */
export const CLEARED_KEY = "cm-view.cleared";
/** Raise when what a page draws from the copy changes shape. The app's version is not checked: an update keeps the page filled. */
export const TAB_VERSION = 1;
export const TAB_MAX_AGE_MS = 24 * 60 * 60_000;
export const TAB_ENTRY_BYTES = 300 * 1024;
export const TAB_TOTAL_BYTES = 2 * 1024 * 1024;
/** Of the entries, what is tried next when the browser says the store is full. */
const LESS = 0.75;

interface Kept { url: string; data: unknown; okAt: number }
interface Copy { v: number; viewer: string; /** From when the page that wrote it kept. */ since: number; entries: Kept[] }

type Box = Pick<Storage, "getItem" | "setItem" | "removeItem">;
/** Even naming a blocked storage throws. */
const store = (name: "sessionStorage" | "localStorage"): Box | undefined => (globalThis as { [k: string]: unknown })[name] as Box | undefined;

/** Set while this page may keep a copy. */
let owner: Pick<Copy, "viewer" | "since"> | undefined;
/** Answers that live outside api.store.ts (the chat list, the projects sidebar), by identity. */
const NOTED: ReadonlySet<string> = new Set(["/api/managers", "/api/workspace/sidebar"]);
const notes = new Map<string, Kept>();

function attempt<T>(what: string, run: () => T): T | undefined {
  try {
    return run();
  } catch (err) {
    console.warn(`tab copy: ${what} failed: ${String(err)}`);
    return undefined;
  }
}

/** Throws the copy away; the page goes on and writes a new one when it is left. */
export const discardTab = (): void => { notes.clear(); attempt("removing", () => store("sessionStorage")?.removeItem(TAB_KEY)); };

/** Throws the copy away and keeps none from this page any more; a tab that sleeps drops its own when it is read. */
export function dropTab(): void {
  owner = undefined;
  discardTab();
  attempt("marking the clear", () => store("localStorage")?.setItem(CLEARED_KEY, String(Date.now())));
}

/** Whether a copy kept from `since` on was cleared after that, by any tab. */
const clearedAfter = (since: number): boolean => !(since > Number(store("localStorage")?.getItem(CLEARED_KEY) ?? 0));

/** An entry of the copy that may still be shown, in the shape its page can draw. */
function usable(e: Partial<Kept> | null, now: number): Entry[] {
  if (typeof e?.url !== "string" || typeof e.okAt !== "number" || !(e.okAt <= now && now - e.okAt < TAB_MAX_AGE_MS)) return [];
  const path = e.url.replace(/^cm:/, "").split("?", 1)[0]!;
  const data = tabData(path, e.data);
  return data === undefined ? [] : [{ url: e.url, path, data, okAt: e.okAt }];
}

/** What this tab held when it was left, and from now on `writeTab` keeps for this reader. In privacy mode nothing is kept or left. */
export function readTab(boot: Pick<ViewBoot, "viewer" | "privacy">): Entry[] {
  owner = undefined;
  notes.clear();
  if (boot.privacy) {
    discardTab();
    return [];
  }
  const now = Date.now();
  owner = { viewer: boot.viewer, since: now };
  const entries = attempt("reading", () => {
    const text = store("sessionStorage")?.getItem(TAB_KEY);
    if (!text) return [];
    const copy = JSON.parse(text) as Partial<Copy> | null;
    if (copy?.v !== TAB_VERSION || copy.viewer !== boot.viewer || !Array.isArray(copy.entries) || clearedAfter(copy.since ?? 0)) return undefined;
    return copy.entries.flatMap((e) => usable(e, now));
  });
  if (!entries) discardTab();
  for (const e of entries ?? []) noteTab(e.url, e.data, e.okAt!);
  return entries ?? [];
}

export const isNoted = (url: string): boolean => !!owner && NOTED.has(url);

/** Remembers an answer that api.store.ts does not hold, for the copy. */
export function noteTab(url: string, data: unknown, okAt: number): void {
  if (isNoted(url) && !((notes.get(url)?.okAt ?? 0) > okAt)) notes.set(url, { url, data, okAt });
}

/** Writes the copy: what is on screen first, then what was used last, as much as fits. */
export function writeTab(): void {
  const mine = owner;
  if (!mine) return;
  // A tab that slept through a clear must not bring back what was cleared; one that cannot tell keeps nothing either.
  if (attempt("reading the clear mark", () => clearedAfter(mine.since)) ?? true) {
    owner = undefined;
    return discardTab();
  }
  const now = Date.now();
  const inStore = heldEntries().sort((a, b) => Number(b.onScreen) - Number(a.onScreen) || b.usedAt - a.usedAt).map(({ entry }) => entry);
  const seen = new Set<string>();
  const entries: Kept[] = [];
  let total = 0;
  for (const e of [...notes.values(), ...inStore]) {
    const id = identityOf(e.url);
    const path = "path" in e ? e.path : e.url;
    if (seen.has(id) || !e.okAt || now - e.okAt >= TAB_MAX_AGE_MS) continue;
    seen.add(id);
    const data = tabData(path, e.data);
    if (data === undefined) continue;
    const kept = { url: e.url, data, okAt: e.okAt };
    const size = JSON.stringify(kept).length;
    if (size > TAB_ENTRY_BYTES || total + size > TAB_TOTAL_BYTES) continue;
    total += size;
    entries.push(kept);
  }
  attempt("saving", () => {
    const box = store("sessionStorage");
    if (!box) return;
    let cause: unknown;
    for (let n = entries.length; n > 0; n = Math.floor(n * LESS)) {
      try {
        return box.setItem(TAB_KEY, JSON.stringify({ v: TAB_VERSION, ...mine, entries: entries.slice(0, n) } satisfies Copy));
      } catch (err) {
        cause = err; // full: once more with less
      }
    }
    box.removeItem(TAB_KEY); // an older copy must not come back in its place
    if (cause) throw cause;
  });
}
