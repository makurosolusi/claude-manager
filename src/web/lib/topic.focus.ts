// The request the owner chose in the summary above the chat, per chat, for this visit. The summary sets it; the chat reads it to
// show only that request's notes (docs/plans/task-markers.md, job D): `useTopicFocus(chatId)` gives the request id (`Topic.id`) or
// null for all, `focusTopic(chatId, null)` is "Show all" and what sending a message does.
import { useSyncExternalStore } from "react";

const chosen = new Map<string, number>();
const listeners = new Set<() => void>();

/** The chosen request of a chat; null = all of them. */
export const focusedTopic = (chatId: string): number | null => chosen.get(chatId) ?? null;

export function focusTopic(chatId: string, requestId: number | null): void {
  if (focusedTopic(chatId) === requestId) return;
  if (requestId === null) chosen.delete(chatId);
  else chosen.set(chatId, requestId);
  for (const listener of listeners) listener();
}

/** A click on a request: chooses it, a second click clears the choice. */
export const toggleTopic = (chatId: string, requestId: number): void => focusTopic(chatId, focusedTopic(chatId) === requestId ? null : requestId);

export function subscribeTopicFocus(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useTopicFocus(chatId: string): number | null {
  const read = () => focusedTopic(chatId);
  return useSyncExternalStore(subscribeTopicFocus, read, read);
}
