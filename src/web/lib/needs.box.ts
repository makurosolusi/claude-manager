// A message about something its own chat stands still for (an approval, an error, the spending limit) would only wait there, so the
// message box asks it on the side.
import { useState, useSyncExternalStore } from "react";
import type { NeedItem } from "../../needs/needs.types.ts";
import { getFocusPick, type NeedTopic, onFocusPick, pickIn, setFocusPick } from "./companion.focus.ts";
import { asideAbout, askNeed, standsFor } from "./needs.ask.ts";
import { useNeeds, type NeedsState } from "./needs.store.ts";

/** Asks on the side: `question` is what is sent, `shown` what he reads as his question, `about` the item it is about. */
export type AskAside = (question: string, shown?: string, about?: NeedTopic) => void;

/** The item is not settled, as far as the list knows: put off is still waiting, and a list or a source that could not be read says nothing. */
function stillWaits({ keys, kind }: NeedItem, { view, error }: NeedsState): boolean {
  if (!view || error || view.partial.includes(kind) || (view.later > 0 && !view.laterItems)) return true;
  return [...view.items, ...(view.laterItems ?? [])].some((i) => i.keys.some((k) => keys.includes(k)));
}

const usePick = (chat: string | undefined) => pickIn(useSyncExternalStore(onFocusPick, getFocusPick, getFocusPick), chat);

/** What he set the switch to himself for an item at the box: it still stands when he comes back to that chat. */
const chosen = new WeakMap<object, boolean>();

/**
 * The box's Ask / Do it switch (true = Ask). An item that becomes the box's topic puts it on Ask, also after he set it otherwise for
 * the one before; without that topic it is back on Do it. Any other pick leaves it alone. `choose` is his own press, `set` the box's.
 */
export function useAskSwitch(chat: string | undefined): [question: boolean, set: (question: boolean) => void, choose: (question: boolean) => void] {
  const pick = usePick(chat);
  const topic = chat && pick?.need ? pick : null;
  const [question, setQuestion] = useState(false);
  const [seen, setSeen] = useState<typeof topic>(null);
  if (topic !== seen) {
    setSeen(topic);
    setQuestion(topic !== null && (chosen.get(topic) ?? true));
  }
  return [question, setQuestion, (q) => { if (topic) chosen.set(topic, q); setQuestion(q); }];
}

/**
 * `chat` stands still for something in the list. Not for a policy request, which is an approval but stops no turn. A pause that is put
 * off, or folded into one card with other chats', names its chat only in its keys.
 */
const standsStill = (chat: string, { view, error }: NeedsState): boolean => !!view && !error
  && (view.items.some((i) => standsFor(i, chat) && !i.key.startsWith("policy:"))
    || [...view.items, ...(view.laterItems ?? [])].some((i) => i.keys.some((k) => k.startsWith(`budget:${chat}:`))));

/**
 * How words about the item at `chat`'s box are asked while the chat stands still; null: they are an ordinary message, also once the item
 * was settled while it stood there. `own`: it stands still for that very item, so all he writes goes this way; else only a question does.
 * Without `onAside` (another side question runs) the item's row shows the question and its answer.
 */
export function useStandingAsk(chat: string | undefined, readOnly: boolean, onAside: AskAside | undefined): [ask: ((words: string) => void) | null, own: boolean] {
  const need = usePick(chat)?.need;
  const needs = useNeeds();
  if (!need || !chat || readOnly) return [null, false];
  const own = standsFor(need.item, chat) && stillWaits(need.item, needs);
  if (!own && !standsStill(chat, needs)) return [null, false];
  return [(words) => {
    setFocusPick(null);
    // The earlier exchange first: a long detail is what gets cut.
    const detail = [need.last, need.detail].filter(Boolean).join(" ");
    if (onAside) onAside(asideAbout(need.title, detail, words), words, need);
    else void askNeed({ ...need, detail, to: chat, text: words, still: true });
  }, own];
}
