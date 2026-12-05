import { hashHref } from "@/lib/hash.route.ts";

/** localStorage keys: the project last used, and per project the chat last open in it. */
export const LAST_ROOT_KEY = "cm-workspace-last-root";
export const lastChatKey = (rootId: string): string => `cm-workspace-last-chat:${rootId}`;

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

const read = (key: string, store: Reader): string | undefined => {
  try { return store.getItem(key) || undefined; } catch { return undefined; }
};
const write = (key: string, value: string | null | undefined, store: Writer): void => {
  try { if (value) store.setItem(key, value); else store.removeItem(key); } catch { /* private mode or quota: the place is just not remembered */ }
};

/** The project last used; undefined when none or storage is unavailable. */
export const readLastRoot = (store: Reader = localStorage): string | undefined => read(LAST_ROOT_KEY, store);
/** Remembers the project last used. */
export const rememberRoot = (rootId: string, store: Writer = localStorage): void => write(LAST_ROOT_KEY, rootId, store);
/** The chat last open in a project. */
export const readLastChat = (rootId: string, store: Reader = localStorage): string | undefined => read(lastChatKey(rootId), store);
/** Remembers the chat open in a project; null forgets it (a new, empty chat or a chat that is gone). */
export const rememberChat = (rootId: string, chat: string | null, store: Writer = localStorage): void => write(lastChatKey(rootId), chat, store);

/** The project to show: the deep link's, else the last used, else the first; each only if it still exists. */
export function pickRoot<R extends { id: string }>(roots: readonly R[] | undefined, linked: string | null, last: string | undefined): R | undefined {
  return roots?.find((r) => r.id === linked) ?? roots?.find((r) => r.id === last) ?? roots?.[0];
}

/** Sidebar link to Workspace: back to the project and chat last used; a bare link when nothing is remembered. */
export function workspaceNavHref(extra: Record<string, string | undefined> = {}, store: Reader = localStorage): string {
  const root = readLastRoot(store);
  return hashHref("/workspace", { ...extra, root, chat: root ? readLastChat(root, store) : undefined });
}
