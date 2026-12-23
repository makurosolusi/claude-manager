import type { NeedItem } from "../../needs/needs.types.ts";

// What this browser put off, so "2 later" can name it: the host's list says only how many there are.

export const LATER_KEY = "cm-needs-later";
const KEPT_MAX = 50;
export interface PutOffItem { keys: string[]; title: string; until: number }

/** What was put off here and is not back yet, soonest first. */
export function readLater(now: number): PutOffItem[] {
  try {
    const all = JSON.parse(localStorage.getItem(LATER_KEY) ?? "[]") as PutOffItem[];
    return all.filter((p) => p.until > now).sort((a, b) => a.until - b.until);
  } catch { return []; } // blocked or foreign storage: the count alone is shown
}

function save(list: readonly PutOffItem[]): void {
  try { localStorage.setItem(LATER_KEY, JSON.stringify(list.slice(-KEPT_MAX))); }
  catch (e) { console.warn(`needs: could not remember what was put off: ${(e as Error).message}`); }
}

export const forgetLater = (keys: readonly string[], now: number): void => save(readLater(now).filter((p) => !p.keys.some((k) => keys.includes(k))));
export function rememberLater(item: Pick<NeedItem, "keys" | "title">, until: number, now: number): void {
  forgetLater(item.keys, now);
  save([...readLater(now), { keys: item.keys, title: item.title, until }]);
}
