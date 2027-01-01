import { useRef, useState } from "react";

/** One long paste that waits beside the message box; `key` names it for as long as the box is drawn. */
export interface PastedCard { key: number; text: string }

/** The cards of one message box, in the order they came. */
export function usePastedCards(first: readonly string[]) {
  const last = useRef(0);
  const card = (text: string): PastedCard => ({ key: ++last.current, text });
  const [cards, setCards] = useState(() => first.map(card));
  return {
    cards,
    texts: cards.map((c) => c.text),
    add: (text: string) => { const next = card(text); setCards((l) => [...l, next]); },
    set: (texts: readonly string[]) => setCards(texts.map(card)),
    edit: (key: number, text: string) => setCards((l) => l.map((c) => (c.key === key ? { ...c, text } : c))),
    remove: (key: number) => setCards((l) => l.filter((c) => c.key !== key)),
  };
}
