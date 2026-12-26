import { useEffect, useRef } from "react";

/**
 * `useEffect` for putting state back to its first value: runs on mount and when one of `keys` really changed, not when a page
 * `Keep` held hidden is shown again and its effects run anew.
 */
export function useKeyEffect(run: () => void, keys: readonly unknown[]): void {
  const last = useRef<readonly unknown[]>(undefined);
  useEffect(() => {
    if (last.current?.every((k, i) => Object.is(k, keys[i]))) return;
    last.current = keys;
    run();
  }, keys);
}
