// What a list page shows before the owner picks anything: on a wide screen, the item opened last in this browser, else the newest.
import { useCallback, useState, useSyncExternalStore } from "react";

/** From Tailwind's `md`: the list and the open item are side by side. */
const WIDE_QUERY = "(min-width: 768px)";

function subscribe(changed: () => void): () => void {
  const mq = matchMedia(WIDE_QUERY);
  mq.addEventListener("change", changed);
  return () => mq.removeEventListener("change", changed);
}

/** True when the screen has room beside the list; false when server-rendered. */
export const useWide = (): boolean => useSyncExternalStore(subscribe, () => matchMedia(WIDE_QUERY).matches, () => false);

type Store = Pick<Storage, "getItem" | "setItem">;
const browserStore = (): Store | null => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }; // storage blocked: nothing is remembered

export function readLast(key: string, store: Store | null = browserStore()): string | null {
  try { return store?.getItem(key) ?? null; } catch (e) { console.debug(`last opened not read (${key})`, e); return null; }
}
export function writeLast(key: string, id: string, store: Store | null = browserStore()): void {
  try { store?.setItem(key, id); } catch (e) { console.debug(`last opened not saved (${key})`, e); }
}

/** `stored` when it is still in the list, else the first of `ids` (the newest); null for an empty list. */
export const chooseLast = (ids: readonly string[], stored: string | null): string | null => (stored && ids.includes(stored) ? stored : ids[0] ?? null);

interface Picked { scope: string; id: string | null }

/** The item to have open: the address's, else the one kept, else one chosen from `ids`. A `gone` one is never it. */
export function nextPick(explicit: string | null, kept: string | null, ids: readonly string[] | undefined, stored: string | null, gone: readonly string[]): string | null {
  const live = (i: string | null) => (i && !gone.includes(i) ? i : null);
  return live(explicit) ?? live(kept) ?? (ids ? chooseLast(ids.filter((i) => !gone.includes(i)), stored) : null);
}

/**
 * The item to open by itself. Chosen once per `scope` and then kept, so a search or a new save never swaps it under the owner's hands.
 * `ids`: newest first, undefined while the list of this scope is not read. `explicit`: the one the address names, which becomes the kept one.
 */
export function useAutoOpen({ storeKey, on, explicit, ids, scope = "" }: { storeKey: string; on: boolean; explicit: string | null; ids: readonly string[] | undefined; scope?: string }): { id: string | null; drop: (id: string) => void } {
  const [pick, setPick] = useState<Picked | null>(null);
  const [gone, setGone] = useState<readonly string[]>([]);
  const kept = pick?.scope === scope ? pick.id : null;
  const next = nextPick(explicit, kept, on ? ids : undefined, on ? readLast(storeKey) : null, gone);
  if (next !== null && next !== kept) setPick({ scope, id: next });
  const drop = useCallback((id: string) => setGone((g) => [...g, id]), []);
  return { id: on ? next : null, drop };
}
