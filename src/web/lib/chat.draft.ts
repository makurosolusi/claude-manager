/**
 * Unsent chat text kept in this browser (localStorage), so a page switch, remount, reload or browser restart never loses it.
 * One entry per message box: `chatDraftKey(chatId)` or `newChatDraftKey(rootId)`. Never sent to the server.
 */

/**
 * A staged image kept in a draft: its host id, its name, and a small preview (`thumb`, a data: URL) so the chip can show the picture
 * again after the page was left (the host has no read route for staged bytes). `expired`: the host swept it, only the name is left.
 */
export interface DraftImage { id: string; name?: string; thumb?: string; expired?: boolean }
export interface ChatDraft { text: string; images: DraftImage[]; at: number }
/** The part of `Storage` used here (tests pass a Map-backed one). */
export type DraftStore = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "cm.draft.";
/** Longest text kept per draft (characters); a longer one is cut, so one box cannot fill the browser's storage. */
export const DRAFT_MAX_CHARS = 100_000;
/** A draft untouched this long is dropped. */
export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Staged images are swept by the host after 24 h (UPLOAD_TTL_MS in src/host/chat.attachments.ts): an older draft keeps its text but not its images. */
export const DRAFT_IMAGE_TTL_MS = 24 * 60 * 60 * 1000;
/** Longest preview kept per image, and per draft (characters of the data URL), so images cannot fill the browser's ~5 MB localStorage. */
export const DRAFT_THUMB_MAX_CHARS = 60_000;
export const DRAFT_THUMBS_MAX_CHARS = 300_000;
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
    const saved = Array.isArray(d.images) ? d.images.filter((i) => i && typeof i.id === "string") : [];
    // Past the host's staging window the bytes are gone: the image stays as an `expired` entry so the box can say so.
    const images: DraftImage[] = saved.map((i) => ({ id: i.id, ...(i.name ? { name: i.name } : {}), ...(fresh && !i.expired ? (typeof i.thumb === "string" ? { thumb: i.thumb } : {}) : { expired: true as const }) }));
    return d.text === "" && images.length === 0 ? undefined : { text: d.text, images, at: d.at };
  } catch { return undefined; /* a corrupt entry reads as no draft */ }
}

/** `images` with the previews that are too big (one, or all together) left out; the ids stay. An expired one stays expired: it keeps its number until the owner removes it. */
function withinThumbCaps(images: readonly DraftImage[]): DraftImage[] {
  let total = 0;
  return images.map(({ id, name, thumb, expired }) => {
    if (expired) return { id, ...(name ? { name } : {}), expired };
    const ok = thumb !== undefined && thumb.length <= DRAFT_THUMB_MAX_CHARS && total + thumb.length <= DRAFT_THUMBS_MAX_CHARS;
    if (ok) total += thumb.length;
    return { id, ...(name ? { name } : {}), ...(ok ? { thumb } : {}) };
  });
}

/** Saves the draft for `key` (an empty one removes it). Last write wins across tabs. */
export function saveDraft(key: string, text: string, images: readonly DraftImage[], now = Date.now(), s?: DraftStore): void {
  try {
    const st = store(s);
    if (!st) return;
    const kept = withinThumbCaps(images);
    if (text === "" && kept.length === 0) { st.removeItem(PREFIX + key); return; }
    st.setItem(PREFIX + key, JSON.stringify({ text: text.slice(0, DRAFT_MAX_CHARS), images: kept, at: now }));
  } catch { /* private mode or quota: the draft is just not kept */ }
}

/** Forgets the draft for `key` (sent, or its chat is gone). */
export function clearDraft(key: string, s?: DraftStore): void {
  try { store(s)?.removeItem(PREFIX + key); } catch { /* storage unavailable: nothing was kept */ }
}

/** Forgets every draft whose key begins with `prefix`. */
export function clearDrafts(prefix: string, s?: DraftStore): void {
  const st = store(s);
  if (!st) return;
  try {
    const keys = Array.from({ length: st.length }, (_, i) => st.key(i));
    for (const k of keys) if (k?.startsWith(PREFIX + prefix)) st.removeItem(k);
  } catch { /* storage unavailable: nothing was kept */ }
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
