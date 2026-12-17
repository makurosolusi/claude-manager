/**
 * Unsent chat text kept in this browser (localStorage), so a page switch, remount, reload or browser restart never loses it.
 * One entry per message box: `chatDraftKey(chatId)` or `newChatDraftKey(rootId)`. Never sent to the server.
 */

export interface ChatDraft { text: string; images: { id: string; name?: string }[]; at: number }
/** The part of `Storage` used here (tests pass a Map-backed one). */
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "cm.draft.";
/** Longest text kept per draft (characters); a longer one is cut, so one box cannot fill the browser's storage. */
export const DRAFT_MAX_CHARS = 100_000;
/** A draft untouched this long is dropped. */
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Staged images are swept by the host after 24 h (UPLOAD_TTL_MS in src/host/chat.attachments.ts): an older draft keeps its text but not its images. */
export const DRAFT_IMAGE_TTL_MS = 24 * 60 * 60 * 1000;
/** Wait after the last keystroke before the draft is written. */
export const DRAFT_SAVE_DELAY_MS = 300;

export const chatDraftKey = (chatId: string): string => `chat:${chatId}`;
export const newChatDraftKey = (rootId: string): string => `new:${rootId}`;

const store = (s?: DraftStore): DraftStore | null => { try { return s ?? localStorage; } catch { return null; } };

/** The saved draft for `key`, or undefined (none, expired, unreadable). */
export function loadDraft(key: string, now = Date.now(), s?: DraftStore): ChatDraft | undefined {
  try {
    const raw = store(s)?.getItem(PREFIX + key);
    if (!raw) return undefined;
    const d = JSON.parse(raw) as Partial<ChatDraft>;
    if (typeof d.text !== "string" || typeof d.at !== "number" || now - d.at > DRAFT_TTL_MS) return undefined;
    const fresh = now - d.at <= DRAFT_IMAGE_TTL_MS;
    const images = fresh && Array.isArray(d.images) ? d.images.filter((i) => i && typeof i.id === "string") : [];
    return d.text === "" && images.length === 0 ? undefined : { text: d.text, images, at: d.at };
  } catch { return undefined; /* a corrupt entry reads as no draft */ }
}

/** Saves the draft for `key` (an empty one removes it). Last write wins across tabs. */
export function saveDraft(key: string, text: string, images: ChatDraft["images"], now = Date.now(), s?: DraftStore): void {
  try {
    const st = store(s);
    if (!st) return;
    if (text === "" && images.length === 0) { st.removeItem(PREFIX + key); return; }
    st.setItem(PREFIX + key, JSON.stringify({ text: text.slice(0, DRAFT_MAX_CHARS), images, at: now }));
  } catch { /* private mode or quota: the draft is just not kept */ }
}

/** Forgets the draft for `key` (sent, or its chat is gone). */
export function clearDraft(key: string, s?: DraftStore): void {
  try { store(s)?.removeItem(PREFIX + key); } catch { /* storage unavailable: nothing was kept */ }
}

/** Removes drafts older than `DRAFT_TTL_MS` and unreadable ones. Returns how many went. */
export function pruneDrafts(now = Date.now(), s?: DraftStore): number {
  const st = store(s);
  if (!st) return 0;
  const drop: string[] = [];
  try {
    for (let i = 0; i < st.length; i++) {
      const k = st.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      let at = 0;
      try { at = (JSON.parse(st.getItem(k) ?? "") as { at?: number }).at ?? 0; } catch { /* unreadable: dropped below */ }
      if (now - at > DRAFT_TTL_MS) drop.push(k);
    }
    for (const k of drop) st.removeItem(k);
  } catch { /* storage unavailable */ }
  return drop.length;
}
