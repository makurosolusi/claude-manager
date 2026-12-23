// "Wrap lines" on code blocks: one remembered choice that every block on the page follows.
import { useSyncExternalStore } from "react";

export const WRAP_KEY = "cm-code-wrap";

export function readWrap(store?: Pick<Storage, "getItem">): boolean {
  try { return (store ?? localStorage).getItem(WRAP_KEY) === "1"; } catch { return false; }
}
export function writeWrap(on: boolean, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(WRAP_KEY, on ? "1" : "0"); } catch { /* storage blocked: the choice holds for this page view */ }
}

let wrap: boolean | null = null;
const listeners = new Set<() => void>();
const current = (): boolean => (wrap ??= readWrap());

/** Whether code wraps, and the switch for every block at once. */
export function useCodeWrap(): [boolean, () => void] {
  const on = useSyncExternalStore((f) => { listeners.add(f); return () => void listeners.delete(f); }, current, () => false);
  return [on, () => { wrap = !on; writeWrap(wrap); for (const f of listeners) f(); }];
}
