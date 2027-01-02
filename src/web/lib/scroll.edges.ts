import { useLayoutEffect, type RefObject } from "react";

/**
 * While `on`, marks a scrolling element with `data-above` / `data-below` when content is hidden past that edge. Set on the element
 * itself, so that scrolling renders nothing.
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, on: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !on) return;
    const mark = (name: string, hidden: boolean) => (hidden ? el.setAttribute(name, "") : el.removeAttribute(name));
    const measure = () => {
      mark("data-above", el.scrollTop > 1);
      mark("data-below", el.scrollHeight - el.clientHeight - el.scrollTop > 1);
    };
    const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    const watch = () => {
      sizes?.disconnect();
      // The tests' DOM has no `children`.
      for (const part of [el, ...Array.from(el.children ?? [])]) sizes?.observe(part);
    };
    const parts = typeof MutationObserver === "undefined" ? undefined : new MutationObserver(() => { watch(); measure(); });
    el.addEventListener("scroll", measure, { passive: true });
    watch();
    parts?.observe(el, { childList: true });
    measure();
    return () => {
      el.removeEventListener("scroll", measure);
      sizes?.disconnect();
      parts?.disconnect();
      mark("data-above", false);
      mark("data-below", false);
    };
  }, [ref, on]);
}
