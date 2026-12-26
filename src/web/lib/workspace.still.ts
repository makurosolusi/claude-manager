import { useEffect, useRef, useState } from "react";

// Rows that come, go or change places by themselves wait while the owner points at their list or writes in it, so a click never lands
// on another row and a half-written answer never leaves the page.

/** The keys to draw: what stood there while `held`, else what is true now. */
export const stillKeys = (before: readonly string[], wanted: readonly string[], held: boolean): readonly string[] => (held ? before : wanted);

/** `items` in the order of `keys`; one that is not in it goes last. */
export function inKeyOrder<T>(items: readonly T[], keys: readonly string[], keyOf: (item: T) => string): T[] {
  const rank = new Map(keys.map((k, i) => [k, i]));
  const at = (item: T) => rank.get(keyOf(item)) ?? keys.length;
  return [...items].sort((a, b) => at(a) - at(b));
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);
/** A tap leaves `:hover` behind on a touch screen, a click leaves a focus nobody sees: only a real pointer and a visible focus hold. */
const isHere = (el: Element | null | undefined): boolean => !!el && ((matchMedia("(hover: hover)").matches && el.matches(":hover")) || !!el.querySelector(":focus-visible"));

/** `wanted`, held as it was while the owner is at `place()`. A new `turn` is his own ask for it, so it comes in at once. */
export function useStill(wanted: readonly string[], place: () => Element | null | undefined, turn = 0): readonly string[] {
  const shown = useRef(wanted);
  const taken = useRef(turn);
  const [, look] = useState(0);
  const changed = !same(shown.current, wanted);
  const held = changed && taken.current === turn && isHere(place());
  const keys = stillKeys(shown.current, wanted, held);
  useEffect(() => { shown.current = keys; taken.current = turn; });
  useEffect(() => {
    const el = held ? place() : null;
    if (!el) return;
    // One frame later the page itself knows that he left.
    const left = () => requestAnimationFrame(() => look((n) => n + 1));
    el.addEventListener("pointerleave", left);
    el.addEventListener("focusout", left);
    return () => { el.removeEventListener("pointerleave", left); el.removeEventListener("focusout", left); };
  }, [held]);
  return keys;
}
