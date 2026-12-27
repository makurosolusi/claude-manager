import { useCallback, useSyncExternalStore } from "react";
import { heldKey, hold as holdIn, peek, subscribe } from "./api.store.ts";

export interface Held<T> {
  data: T | undefined;
  /** When `data` was really read (ms), also after a reload. */
  okAt: number | undefined;
  /** `data` comes from before the reload and was not read again yet: show it, start nothing from it. */
  restored: boolean;
  /** Keeps a new answer; an unchanged one draws nothing again. Stable while `name` stays. */
  hold: (data: T) => void;
}

/**
 * The last answer kept under `name`, by any part of the page, on an earlier visit to it or before a reload; null holds nothing.
 * Only names listed in view.tab.allow.ts outlive a reload. `reads` false: the caller reads nothing for it now.
 */
export function useHeld<T>(name: string | null, reads = true): Held<T> {
  const key = name === null ? "" : heldKey(name);
  const listen = useCallback((cb: () => void) => (key ? subscribe(key, cb, reads) : () => {}), [key, reads]);
  const entry = useSyncExternalStore(listen, () => peek(key), () => undefined);
  const hold = useCallback((data: T) => { if (name !== null) holdIn(name, data); }, [name]);
  return { data: entry?.data as T | undefined, okAt: entry?.okAt, restored: entry?.restored ?? false, hold };
}
