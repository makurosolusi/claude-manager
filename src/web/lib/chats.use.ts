import { useEffect, useSyncExternalStore } from "react";
import type { ChatsFrame } from "../../chats/chats.types.ts";
import { chatsApi } from "./chats.client.ts";
import { ChatsStore, type ChatsView } from "./chats.store.ts";
import type { SocketEvent } from "./managers.socket.ts";
import { useManagersSocket } from "./use.managers.ts";

/** The page's one copy of the owner's Telegram conversations. */
export const chatsStore = new ChatsStore(chatsApi);

/** The server's "something changed". The cast goes once this frame is one of the socket's own types. */
const CHANGED = ("chats" satisfies ChatsFrame["type"]) as string as SocketEvent;

/** Asks for them again and again while `on`. */
function useWatched(on: boolean, store: ChatsStore): void {
  const socket = useManagersSocket();
  useEffect(() => {
    if (!on) return;
    const stop = store.watch();
    const off = socket.on(CHANGED, () => void store.changed());
    return () => { off(); stop(); };
  }, [on, socket, store]);
}

/** The conversations, kept fresh while `on`. Any number of places may use it at once: they share one store and one request. */
export function useChats(on: boolean, store: ChatsStore = chatsStore): ChatsView {
  useWatched(on, store);
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

/** What the card around them needs to know. */
export interface ChatsPart extends Pick<ChatsView, "state" | "trouble"> {
  /** A conversation is open. */
  open: boolean;
}
const parts = new WeakMap<ChatsStore, ChatsPart>();
/** The same object until something of it changed, so who uses it does not draw again for the messages of the open conversation. */
function partOf(store: ChatsStore): ChatsPart {
  const { state, trouble, thread } = store.snapshot();
  const open = thread !== null;
  const old = parts.get(store);
  if (old && old.state === state && old.trouble === trouble && old.open === open) return old;
  const part = { state, trouble, open };
  parts.set(store, part);
  return part;
}

/** `useChats` for a place that draws a lot and shows no message itself. */
export function useChatsPart(on: boolean, store: ChatsStore = chatsStore): ChatsPart {
  useWatched(on, store);
  const part = () => partOf(store);
  return useSyncExternalStore(store.subscribe, part, part);
}
