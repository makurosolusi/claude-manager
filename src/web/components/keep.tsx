import { Activity, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";

/** Marks the wrapper of a page Keep holds out of sight: in the document, but not on the screen. */
export const KEPT_HIDDEN = "data-kept-hidden";

/** False for no element, and for one inside a page Keep holds out of sight. */
export const onScreen = (el: Element | null | undefined): boolean => !!el && !el.closest?.(`[${KEPT_HIDDEN}]`);

interface Kept { id: string; node: ReactNode }

/** The shown page first, so React never moves it and lookups by id find it, then the hidden ones by how recently they were shown. */
function keptList(held: Kept[], id: string | null, node: ReactNode, max: number): Kept[] {
  const shown = id === null ? [] : [{ id, node }];
  return [...shown, ...held.filter((k) => k.id !== id).slice(0, Math.max(0, max - shown.length))];
}

const same = (a: Kept[], b: Kept[]) => a.length === b.length && a.every((k, i) => k.id === b[i]!.id && k.node === b[i]!.node);

/**
 * Draws `children` as the page `id`, and holds the last `max` pages hidden instead of removing them, so coming back shows them as
 * they were left: state and scroll stay, effects stop while hidden. `id: null` shows none; `max` 0 keeps nothing.
 */
export function Keep({ id, max, children }: { id: string | null; max: number; children: ReactNode }) {
  const [held, setHeld] = useState<Kept[]>([]);
  const next = keptList(held, id, children, max);
  if (!same(next, held)) setHeld(next);
  return next.map((k) => (
    <div key={k.id} className="contents" {...(k.id === id ? {} : { [KEPT_HIDDEN]: "" })}>
      <Activity mode={k.id === id ? "visible" : "hidden"}>
        <Held>{k.node}</Held>
      </Activity>
    </div>
  ));
}

/** One page's box. Its effects are torn down when the page is hidden and run again when it is shown. */
function Held({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const scrolled = useRef(new Map<Element, { top: number; left: number }>());
  /** Media that started playing here, portals included (React hands their events up, the box's own search does not reach them). */
  const played = useRef(new Set<HTMLMediaElement>());
  const wasHidden = useRef(false);

  useLayoutEffect(() => {
    // The browser may drop the scroll position of a box that was not drawn; one already placed again (following the chat) stays.
    for (const [el, at] of scrolled.current) {
      if (!el.isConnected) scrolled.current.delete(el);
      else if (el.scrollTop === 0 && el.scrollLeft === 0) { el.scrollTop = at.top; el.scrollLeft = at.left; }
    }
    const node = box.current!;
    return () => {
      // A modal or top-layer popover nobody can see would still block the page shown instead.
      node.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((d) => d.close());
      node.querySelectorAll<HTMLElement>(":popover-open").forEach((p) => p.hidePopover());
      for (const m of [...node.querySelectorAll<HTMLMediaElement>("video, audio"), ...played.current]) m.pause();
      played.current.clear();
      wasHidden.current = true;
    };
  }, []);
  // The address changed while this page was not listening (`?locate=`, `?board=1`): tell its listeners, which are back by now.
  useEffect(() => {
    if (wasHidden.current) dispatchEvent(new Event("hashchange"));
    wasHidden.current = false;
  }, []);

  const noteScroll = (e: SyntheticEvent) => {
    const el = e.target as Element;
    scrolled.current.set(el, { top: el.scrollTop, left: el.scrollLeft });
  };
  return (
    <div ref={box} className="contents" onScrollCapture={noteScroll} onPlayCapture={(e) => played.current.add(e.target as HTMLMediaElement)}>
      {children}
    </div>
  );
}
