// "Next chat that needs you": one rule for the button beside the bell and for Alt+N, read from the page's one list of what waits.
import type { NeedItem } from "../../needs/needs.types.ts";
import { hashHref } from "./hash.route.ts";

/** The chats that wait for him, longest waiting first, each once. */
export const waitingChats = (items: readonly Pick<NeedItem, "managerId" | "at">[]): string[] =>
  [...new Set([...items].sort((a, b) => a.at - b.at).flatMap((i) => (i.managerId ? [i.managerId] : [])))];

/** The one after the chat he is in, around the list; undefined when no other waits. */
export function nextWaiting(chats: readonly string[], current: string | undefined): string | undefined {
  const next = chats[(chats.indexOf(current ?? "") + 1) % Math.max(1, chats.length)];
  return next === current ? undefined : next;
}

/** No project in the link: the page opens the chat's own. */
export const waitingHref = (chat: string): string => hashHref("/workspace", { chat });
