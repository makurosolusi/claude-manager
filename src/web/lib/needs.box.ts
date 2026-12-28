// A message about something its own chat stands still for (an approval, an error, the spending limit) would only wait there, so the
// message box asks it on the side.
import { useSyncExternalStore } from "react";
import { getFocusPick, onFocusPick, pickIn, setFocusPick } from "./companion.focus.ts";
import { asideAbout, askNeed, standsFor } from "./needs.ask.ts";

/** Asks on the side: `question` is what is sent, `shown` what he reads as his question. */
export type AskAside = (question: string, shown?: string) => void;

/**
 * How words about the item at `chat`'s box are asked while the chat stands still for it; null: they are an ordinary message.
 * Without `onAside` (another side question runs) the item's row shows the question and its answer.
 */
export function useStandingAsk(chat: string | undefined, readOnly: boolean, onAside: AskAside | undefined): ((words: string) => void) | null {
  const pick = pickIn(useSyncExternalStore(onFocusPick, getFocusPick, getFocusPick), chat);
  const need = pick?.need;
  if (!need || !chat || readOnly || !standsFor(need.item, chat)) return null;
  return (words) => {
    setFocusPick(null);
    if (onAside) onAside(asideAbout(need.title, need.detail, words), words);
    else void askNeed({ ...need, to: chat, text: words });
  };
}
