import { useEffect, useSyncExternalStore } from "react";
import type { PeopleChatEvent } from "../../people/people.types.ts";
import { peopleApi } from "./people.client.ts";
import { PeopleStore, type PeopleState, type ThreadState } from "./people.store.ts";

/** The page's one copy of the chats. */
export const peopleStore = new PeopleStore(peopleApi);

export const chatFrame = (ev: unknown): ev is PeopleChatEvent => {
  const e = ev as Partial<PeopleChatEvent> | null;
  return !!e && e.type === "peopleChat" && typeof e.sound === "boolean" && typeof e.at === "number";
};

/** Call with every `peopleChat` event of the live socket: what is open asks again. Without a user of the hook nothing is asked. */
export const peopleChatChanged = (_event?: PeopleChatEvent, store: PeopleStore = peopleStore): void => { if (store.watched) void store.changed(); };

export interface PeopleChat extends PeopleState { /** The conversation with `device`, or null without one. */ thread: ThreadState | null; store: PeopleStore }

/**
 * The chats, and one open conversation when `device` is given. Any number of places may use it at once: they share one store, one
 * poll and one request.
 */
export function usePeopleChat(device: string | null = null, store: PeopleStore = peopleStore): PeopleChat {
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  useEffect(() => store.watch(device), [store, device]);
  return { ...state, thread: device === null ? null : state.threads.get(device) ?? null, store };
}
