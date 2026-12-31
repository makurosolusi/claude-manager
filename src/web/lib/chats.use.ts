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

/** The conversations, kept fresh while `on`. Any number of places may use it at once: they share one store and one request. */
export function useChats(on: boolean, store: ChatsStore = chatsStore): ChatsView {
  const socket = useManagersSocket();
  const view = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  useEffect(() => {
    if (!on) return;
    const stop = store.watch();
    const off = socket.on(CHANGED, () => void store.changed());
    return () => { off(); stop(); };
  }, [on, socket, store]);
  return view;
}
