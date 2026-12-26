// Which picture choices have their card on the page now, so a "Needs you" row can lead to it instead of drawing the pictures.
import { useSyncExternalStore } from "react";

const cards = new Map<number, HTMLElement>();
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => void subs.delete(f); };

/** For an effect: the card of question `id` is on the page until the returned function runs. */
export function showPickCard(id: number, el: HTMLElement): () => void {
  cards.set(id, el);
  tell();
  return () => {
    if (cards.get(id) === el && cards.delete(id)) tell();
  };
}

export function usePickCard(id: number | undefined): HTMLElement | undefined {
  const get = () => cards.get(id!);
  return useSyncExternalStore(subscribe, get, get);
}
