import { hashHref } from "@/lib/hash.route.ts";

/** localStorage keys: the project last used, and per project the chat last open in it. */
export const LAST_ROOT_KEY = "cm-workspace-last-root";
export const lastChatKey = (rootId: string): string => `cm-workspace-last-chat:${rootId}`;

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

const read = (key: string, store?: Reader): string | undefined => {
  try { return (store ?? localStorage).getItem(key) || undefined; } catch { return undefined; }
};
const write = (key: string, value: string | null | undefined, store?: Writer): void => {
  try { const s = store ?? localStorage; if (value) s.setItem(key, value); else s.removeItem(key); } catch { /* private mode or quota: the place is just not remembered */ }
};

/** The project last used; undefined when none or storage is unavailable. */
export const readLastRoot = (store?: Reader): string | undefined => read(LAST_ROOT_KEY, store);
/** Remembers the project last used. */
export const rememberRoot = (rootId: string, store?: Writer): void => write(LAST_ROOT_KEY, rootId, store);
/** The chat last open in a project. */
export const readLastChat = (rootId: string, store?: Reader): string | undefined => read(lastChatKey(rootId), store);
/** Remembers the chat open in a project; null forgets it (a new, empty chat or a chat that is gone). */
export const rememberChat = (rootId: string, chat: string | null, store?: Writer): void => write(lastChatKey(rootId), chat, store);

/** The project to show: the deep link's, else the last used, else the first; each only if it still exists. */
export function pickRoot<R extends { id: string }>(roots: readonly R[] | undefined, linked: string | null, last: string | undefined): R | undefined {
  return roots?.find((r) => r.id === linked) ?? roots?.find((r) => r.id === last) ?? roots?.[0];
}

/** The project a chat runs in: the listed one that holds its folder, the innermost when several do. Undefined for a chat that is not listed, or one outside every project. */
export function rootOfChat<R extends { id: string }>(roots: readonly R[], chats: readonly { id: string; cwd: string | null }[], chat: string): R | undefined {
  const cwd = chats.find((c) => c.id === chat)?.cwd;
  if (!cwd) return undefined;
  return roots.filter((r) => cwd === r.id || cwd.startsWith(`${r.id}/`)).sort((a, b) => b.id.length - a.id.length)[0];
}

/** Sidebar link to Workspace: back to the project and chat last used; a bare link when nothing is remembered. */
export function workspaceNavHref(extra: Record<string, string | undefined> = {}, store?: Reader): string {
  const root = readLastRoot(store);
  return hashHref("/workspace", { ...extra, root, chat: root ? readLastChat(root, store) : undefined });
}

/**
 * True while an Open folder link (`?opened=`) is not resolved yet: the page still points at the previous project then, so it shows
 * a loading state instead of that project's new chat. Ends when the folder is found (the link is replaced), was not found after one
 * re-read (`unfound`), or the re-read failed.
 */
export const awaitingOpen = (opened: string | null, unfound: string | null, refreshFailed: boolean): boolean => !!opened && unfound !== opened && !refreshFailed;
