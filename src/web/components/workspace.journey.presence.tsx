// Calm chat motion (T-1526): what comes and goes above the chat, and the rows of the journey card, fades instead of cutting.
// Presence follows the data only, never a measured size (T-1251), and only opacity and transform move.
import { useLayoutEffect, useReducer, useRef, type ReactNode } from "react";
import { fadeIn, fadeOut } from "@/lib/move.ts";

interface Kept<T> { key: string | number; item: T; leaving: boolean }
export interface Drawn<T> extends Kept<T> { ref: (node: HTMLElement | null) => void }

/** `items`, plus the ones that just left, held in their place while they fade. What is there at the first `ready` commit
 *  (a page load, a switch of chat) is shown at once; only later changes move. */
export function usePresence<T>(items: readonly T[], keyOf: (item: T) => string | number, ready = true): Drawn<T>[] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const shown = useRef<Kept<T>[]>([]);
  const watching = useRef(false);
  const nodes = useRef(new Map<string | number, HTMLElement>());
  const fades = useRef(new Map<string | number, Animation>());
  const out: Kept<T>[] = items.map((item) => ({ key: keyOf(item), item, leaving: false }));
  shown.current.forEach((old, i) => {
    if (!out.some((o) => o.key === old.key)) out.splice(i, 0, { ...old, leaving: true });
  });
  useLayoutEffect(() => {
    const before = new Map(shown.current.map((s) => [s.key, s]));
    shown.current = out;
    if (!watching.current) { watching.current = ready; return; }
    const drop = (key: string | number) => {
      fades.current.delete(key);
      shown.current = shown.current.filter((s) => s.key !== key);
      redraw();
    };
    for (const { key, leaving } of out) {
      const old = before.get(key);
      const node = nodes.current.get(key);
      if (leaving) {
        if (old?.leaving) continue;
        const fade = node ? fadeOut(node) : null;
        if (!fade) { drop(key); continue; }
        fades.current.set(key, fade);
        fade.onfinish = () => drop(key);
      } else if (old?.leaving) {
        fades.current.get(key)?.cancel();
        fades.current.delete(key);
      } else if (!old && node) fadeIn(node);
    }
  });
  return out.map((o) => ({ ...o, ref: (node) => { if (node) nodes.current.set(o.key, node); else nodes.current.delete(o.key); } }));
}

/** One thing that comes and goes. `ready` false: whether it is there is not known yet. */
export function Appear({ children, ready }: { children: ReactNode; ready?: boolean }) {
  return usePresence(children ? [children] : [], () => 0, ready).map((d) => <div key={d.key} ref={d.ref} inert={d.leaving}>{d.item}</div>);
}
