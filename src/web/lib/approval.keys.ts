import { useEffect, useId, useRef, useSyncExternalStore, type RefObject } from "react";
import { nativeLayerOpen } from "./escape.ts";
import { answerKeyOf, isAnswerFocusKey } from "./shortcuts.ts";

// Answering an approval with the keyboard (IMPROVE H11): one key puts the focus on the newest card, and only there Y and N press its own
// buttons, so what asks for two presses asks for two here too. No key ever presses "Always".

interface Card { at: string; el: () => HTMLElement | null }
const cards = new Map<string, Card>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

/** The card asked for last; of two copies of one approval, the one drawn last. */
export const newestOf = (all: Iterable<readonly [string, Pick<Card, "at">]>): string | null =>
  [...all].reduce<readonly [string, Pick<Card, "at">] | null>((best, c) => (!best || c[1].at >= best[1].at ? c : best), null)?.[0] ?? null;
const newest = () => newestOf(cards);

function onFocusKey(e: KeyboardEvent): void {
  if (!isAnswerFocusKey(e) || e.defaultPrevented || e.repeat || nativeLayerOpen()) return;
  const el = cards.get(newest() ?? "")?.el();
  if (!el) return;
  e.preventDefault();
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Puts a card that waits (`on`) among those the key can reach. `newest`: it is the one, so it says the keys. */
export function useAnswerCard(at: string, on: boolean): { ref: RefObject<HTMLElement | null>; newest: boolean } {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!on) return;
    if (cards.size === 0) document.addEventListener("keydown", onFocusKey);
    cards.set(id, { at, el: () => ref.current });
    changed();
    return () => {
      cards.delete(id);
      if (cards.size === 0) document.removeEventListener("keydown", onFocusKey);
      changed();
    };
  }, [id, at, on]);
  return { ref, newest: useSyncExternalStore(subscribe, newest, () => null) === id && on };
}

interface CardKey { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean }
/** Presses the card's own Allow or Refuse for Y or N. Only with the focus on the card itself: in a field or on a button inside it the key is theirs. */
export function pressAnswer(e: CardKey, target: unknown, card: { querySelector: (s: string) => unknown }): boolean {
  const answer = target === card ? answerKeyOf(e) : null;
  if (answer) (card.querySelector(`[data-answer=${answer}]`) as { click: () => void } | null)?.click();
  return answer !== null;
}
