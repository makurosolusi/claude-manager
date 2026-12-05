import { useEffect, useState } from "react";
import { parseHash, withParams } from "./hash.route.ts";

export type Layout = "grid" | "list";
const LAYOUTS: readonly Layout[] = ["grid", "list"];
const keyOf = (id: string) => `cm-layout:${id}`;
const hashNow = () => (typeof location === "undefined" ? "" : location.hash);

/** `key` from the hash query when it is one of `values`, else null (absent or junk). */
export function urlValue<T extends string>(hash: string, key: string, values: readonly T[]): T | null {
  const v = parseHash(hash).params.get(key);
  return v !== null && (values as readonly string[]).includes(v) ? (v as T) : null;
}

/** Stored value of `storageKey` when it is one of `values`; null when unset, junk or storage is blocked. */
function loadPref<T extends string>(storageKey: string, values: readonly T[]): T | null {
  try {
    const v = localStorage.getItem(storageKey);
    return v !== null && (values as readonly string[]).includes(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

/** Saves a preference; a blocked storage only costs the preference, so it is reported and otherwise ignored. */
function savePref(storageKey: string, value: string): void {
  try {
    localStorage.setItem(storageKey, value);
  } catch (e) {
    console.warn(`pref: could not save ${storageKey}`, e);
  }
}

/** Saved layout of view `id`; Grid when unset, unreadable or junk (storage can be blocked). */
export const loadLayout = (id: string): Layout => loadPref(keyOf(id), LAYOUTS) ?? "grid";

/** Saves the layout of view `id`. */
export const saveLayout = (id: string, layout: Layout): void => savePref(keyOf(id), layout);

/**
 * A choice that lives in the URL (`#/page?key=value`, so links and reloads keep it), else in `storageKey`, else `fallback`.
 * Setting it rewrites the address in place (no new history entry) and saves it. Read it only from this hook, not from the route's params:
 * an in-place rewrite does not fire `hashchange`.
 */
export function useUrlPref<T extends string>(key: string, values: readonly T[], fallback: T, storageKey?: string): [T, (v: T) => void] {
  const read = () => urlValue(hashNow(), key, values) ?? (storageKey ? loadPref(storageKey, values) : null) ?? fallback;
  const [value, setValue] = useState<T>(read);
  useEffect(() => {
    const onHash = () => setValue(read());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, [key, storageKey]);
  const set = (v: T) => {
    setValue(v);
    history.replaceState(history.state, "", withParams(parseHash(location.hash), { [key]: v }));
    if (storageKey) savePref(storageKey, v);
  };
  return [value, set];
}

/** Grid/List choice of view `id`: `?layout=` in the URL, else the browser's saved choice. */
export const useLayoutPref = (id: string): [Layout, (l: Layout) => void] => useUrlPref("layout", LAYOUTS, "grid", keyOf(id));
