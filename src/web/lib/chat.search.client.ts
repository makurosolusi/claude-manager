// Search in what was said (GET /api/search), for the quick search and the sidebar's box: one hook, one link, one pair of texts.
import { useEffect, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { MinePage } from "../../search/search.said.ts";
import { SEARCH_MAX_CHARS, searchWords, type ChatHit, type ChatLast, type ChatSearchPage } from "../../search/search.types.ts";
import { withQuery } from "./api.client.ts";
import { locateParam } from "./chat.locate.ts";
import { REOPEN_PARAM } from "./chat.reopen.ts";
import { hashHref } from "./hash.route.ts";
import { apiJson } from "./workspace.files.ts";

export type { ChatHit };
/** Wait after the last keystroke before asking. */
export const SEARCH_DEBOUNCE_MS = 150;
const SAY = words(
  { reading: "Still reading your chats. More may turn up in a moment.", failed: "Could not search in your chats." },
  { reading: "Chat Anda masih dibaca. Sebentar lagi mungkin ada hasil tambahan.", failed: "Tidak bisa mencari di chat Anda." },
);
/** While the chats are still being read, a missing hit is no proof. */
export const readingText = (): string => SAY().reading;
export const searchFailedText = (): string => SAY().failed;
/** Opens the quick search with these words. */
export const SEARCH_EVENT = "cm:search";
export const searchEverywhere = (query: string): void => void dispatchEvent(new CustomEvent<string>(SEARCH_EVENT, { detail: query }));

export interface ChatFound { hits: ChatHit[]; /** Asked and not answered yet. */ busy: boolean; reading: boolean; failed: boolean }
const NONE: ChatFound = { hits: [], busy: false, reading: false, failed: false };

/** What was said that matches `query`, in every project or in `root`; waits for a pause in typing, and an older answer never replaces a newer one. */
export function useChatSearch(query: string, o: { root?: string; limit: number }): ChatFound {
  const q = query.trim().slice(0, SEARCH_MAX_CHARS);
  const asks = searchWords(q).length > 0;
  const [got, setGot] = useState<ChatFound & { key: string }>({ ...NONE, key: "" });
  const key = `${o.root ?? ""}\n${q}`;
  useEffect(() => {
    if (!asks) return;
    let live = true;
    const timer = setTimeout(() => {
      apiJson<ChatSearchPage>("GET", withQuery("/api/search", { q, root: o.root, limit: o.limit })).then(
        (r) => { if (live) setGot({ hits: r.hits, busy: false, reading: r.state === "reading", failed: false, key }); },
        (e: unknown) => { if (live) { console.warn("chat search failed", e); setGot({ ...NONE, failed: true, key }); } },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [key, asks, o.limit]);
  if (!asks) return NONE;
  return got.key === key ? got : { ...got, busy: true }; // the last hits stay until the new ones are here
}

/** Opens the chat (reopened when nothing runs it) at the found message, its words marked. */
export const hitHref = (h: Pick<ChatHit, "chat" | "root" | "message" | "near">, query: string): string =>
  hashHref("/workspace", { root: h.root || undefined, chat: h.chat, ...REOPEN_PARAM, locate: locateParam({ kind: "said", message: h.message, near: h.near, words: searchWords(query).join(" ").slice(0, SEARCH_MAX_CHARS) }) });

export type { MinePage };
/** A page of the owner's own messages in a chat; `q` filters them all, `before` asks for older ones. */
export const mineMessages = (session: string, q: string, before: number | null): Promise<MinePage> =>
  apiJson<MinePage>("GET", withQuery("/api/search/mine", { session, q: q.trim().slice(0, SEARCH_MAX_CHARS), before: before ?? undefined }));

/** The last sentence of a chat. */
export const lastSaid = (session: string): Promise<ChatLast> => apiJson<ChatLast>("GET", withQuery("/api/search/last", { session }));
