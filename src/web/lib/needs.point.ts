// "Ask" on something that waits: it becomes the topic of a chat's message box, also when that chat opens first (docs/plans/needs-ask.md).
import { useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { centralHref, isCentralRow } from "./central.ts";
import { type NeedTopic, pickNeed } from "./companion.focus.ts";
import { hashHref, isChatPath, parseHash } from "./hash.route.ts";
import { askTarget } from "./needs.ask.ts";
import { chatIsOpen } from "./needs.jump.ts";

/** A chat that opens later than this does not take the focus any more; the topic still stands at its box. */
const ARRIVE_MS = 10_000;

/** What puts him in a chat's message box, for each chat whose box is on the page. */
const boxes = new Map<string, () => void>();
/** The chat on its way to be shown. */
let coming: { chat: string; at: number } | null = null;

/** The chat a question about `item` goes to; `open`: the open chat, else the one the address shows. */
export function needChat(item: NeedItem, chats: readonly ManagerRow[], open?: string): ManagerRow | undefined {
  const { path, params } = parseHash(typeof location === "undefined" ? "" : location.hash);
  return askTarget(item, chats, open ?? (isChatPath(path) ? params.get("chat") ?? undefined : undefined));
}

/** Makes the item the topic of the chat's next message and puts him in its box. `onLeave`: what lies over the page closes first. */
export function askAbout(need: NeedTopic, chat: ManagerRow, onLeave?: () => void): void {
  flushSync(() => onLeave?.()); // a drawer is modal: the box can take the focus only once it is closed
  pickNeed(need, chat.id);
  const enter = boxes.get(chat.id);
  if (enter && chatIsOpen(location.hash, chat.id)) return enter();
  coming = { chat: chat.id, at: Date.now() };
  if (!chatIsOpen(location.hash, chat.id)) location.hash = isCentralRow(chat) ? centralHref(chat.id) : hashHref("/workspace", { root: chat.cwd, chat: chat.id });
}

/** For the foot of a chat, which is there only with its message box: `enter` runs when "Ask" leads to this chat. */
export function useNeedArrival(chat: string, enter: () => void): void {
  const latest = useRef(enter);
  latest.current = enter;
  useEffect(() => {
    const run = () => latest.current();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Not in the effect itself: `enter` draws at once. After the page followed the address.
    const arrive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (coming?.chat !== chat || !chatIsOpen(location.hash, chat)) return;
        const fresh = Date.now() - coming.at <= ARRIVE_MS;
        coming = null;
        if (fresh) run();
      });
    };
    boxes.set(chat, run);
    if (coming) arrive();
    addEventListener("hashchange", arrive);
    return () => {
      clearTimeout(timer);
      removeEventListener("hashchange", arrive);
      if (boxes.get(chat) === run) boxes.delete(chat);
    };
  }, [chat]);
}
