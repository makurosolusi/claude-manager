import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { shownRect } from "@/lib/move.ts";

// Which message box shows the speaking controls (speech.chip.tsx): one on the page at a time, the speaker's own if it can be seen,
// else the first one that can. While none can, the status bar or a row of its own has them (speech.controls.tsx).

interface Box { managerId: string | undefined; seen: boolean }

let boxes: Box[] = [];
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

function chosen(speaker: string | undefined): Box | undefined {
  const seen = boxes.filter((b) => b.seen);
  return seen.find((b) => b.managerId === speaker) ?? seen[0];
}

/** Some message box can be seen, so the controls are in it. */
export const useBoxShown = (): boolean => useSyncExternalStore(subscribe, () => boxes.some((b) => b.seen), () => false);

/** Registers the element around `mark` as a message box of `managerId`; `here`: the controls belong in it now. */
export function useSpeechBox(managerId: string | undefined, speaker: string | undefined) {
  const mark = useRef<HTMLSpanElement>(null);
  const own = useRef<Box | null>(null);
  useLayoutEffect(() => {
    const el = mark.current?.parentNode as HTMLElement | undefined;
    if (!el) return;
    const box: Box = { managerId, seen: false };
    own.current = box;
    boxes.push(box);
    // On a phone a list may lie over the chat, which is then inert.
    const look = () => {
      const seen = !!shownRect(el) && !el.closest("[inert]");
      if (seen !== box.seen) { box.seen = seen; tell(); }
    };
    look();
    const moved = new IntersectionObserver(look, { threshold: [0, 1] });
    moved.observe(el);
    const covered = new MutationObserver(look);
    covered.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
    return () => { moved.disconnect(); covered.disconnect(); boxes = boxes.filter((b) => b !== box); own.current = null; tell(); };
  }, [managerId]);
  const here = useSyncExternalStore(subscribe, () => own.current !== null && chosen(speaker) === own.current, () => false);
  return { mark, here };
}
