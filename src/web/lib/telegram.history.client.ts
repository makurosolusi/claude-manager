import { useCallback, useEffect, useRef, useState } from "react";
import type { TgHistoryItem, TgHistoryMedia, TgHistoryPage } from "../../telegram/telegram.verbs.types.ts";
import { currentLang, words } from "../../lang/lang.ts";
import { FilesError, apiJson, whyFailed } from "./workspace.files.ts";
import { withQuery } from "./api.client.ts";
import { heldKey, hold, peek } from "./api.store.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { settingsHref } from "./settings.routes.ts";

/** Telegram's own place in Settings (the Telegram entry of the Notifications section). */
export const TELEGRAM_SETTINGS_HREF = settingsHref("notifications", { focus: "telegram" });

// The Telegram page's calls and pure helpers (server: telegram.history.api.ts; plan docs/plans/telegram-page-t565.md §4).
// Message text came from Telegram and is untrusted: show it through chat.bubble.tsx (markdown without HTML, images or links), never as HTML.

export const MESSAGES_PATH = "/api/telegram/messages";
const MEDIA_PATH = "/api/telegram/media/";
/** The page and the expanded widget read new messages this often while the tab is visible. */
export const TELEGRAM_POLL_MS = 5_000;
/** One page of history (the server allows 1-100). */
export const PAGE_LIMIT = 50;
/** The most messages the list keeps in the DOM; past it, search reaches older ones. */
export const LIST_MAX = 400;
/** A note's longest text: the server's SEND_TEXT_MAX (telegram.send.ts), which checks it again. */
export const NOTE_MAX = 3_500;
/** The composer shows its counter from this many characters. */
export const NOTE_COUNTER_FROM = 3_000;
/** Messages from one sender this close together form a run (closer, one tail). */
export const RUN_GAP_MS = 5 * 60_000;
/** Further than this from the bottom, the list shows "Jump to newest". */
export const JUMP_PX = 300;
const DAY_MS = 86_400_000;

/** A row of the list: a kept message, or one still waiting in the outbox (`status: "queued"`, id `q<n>`). */
export type ChatMsg = Omit<TgHistoryItem, "id" | "status"> & { id: number | string; status: TgHistoryItem["status"] | "queued" };
export type HistoryQuery = { before?: number; after?: number; limit?: number; q?: string };

const HOST_DOWN: TgHistoryPage = { hostDown: true, messages: [], queued: [], linked: false, bot: null, more: false };

/** One page; a stopped host is an answer (`hostDown`), not an error. */
export async function fetchPage(query: HistoryQuery): Promise<TgHistoryPage> {
  try {
    return await apiJson<TgHistoryPage>("GET", withQuery(MESSAGES_PATH, query));
  } catch (err) {
    if (err instanceof FilesError && err.code === "host-down") return HOST_DOWN;
    throw err;
  }
}

/** A note to the owner's phone, sent by the bot. */
export const sendNote = (text: string) => apiJson<{ status: "queued" | "not-linked" }>("POST", MESSAGES_PATH, { json: { text } });

/** The kept copy's address, or null when it was not kept. */
export const mediaUrl = (m: Pick<TgHistoryMedia, "file">): string | null => (m.file ? `${MEDIA_PATH}${encodeURIComponent(m.file)}` : null);

const SAY = words(
  { file: "File", photo: "Photo", video: "Video", gif: "GIF", today: "Today", yesterday: "Yesterday", notLinked: "Not linked" },
  { file: "File", photo: "Foto", video: "Video", gif: "GIF", today: "Hari ini", yesterday: "Kemarin", notLinked: "Belum aktif" },
);

/** A media item in words, for the widget and a missing copy. */
export function mediaLabel(m: TgHistoryMedia): string {
  const t = SAY();
  if (m.type === "document") return m.name || t.file;
  return m.type === "photo" ? t.photo : m.type === "video" ? t.video : t.gif;
}

const localDay = (t: number) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
/** `YYYY-MM-DD` in local time: the key of a day group. */
export const dayKey = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** The day pill: Today, Yesterday, then the local date (the year only when it is not this year). */
export function dayLabel(iso: string, now: number): string {
  const days = daysAgo(iso, now);
  if (days === 0) return SAY().today;
  if (days === 1) return SAY().yesterday;
  const d = new Date(iso);
  return d.toLocaleDateString(currentLang() === "id" ? "id-ID" : undefined, { day: "numeric", month: "short", ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}

/** Local calendar days between `iso` and `now`: 0 today, 1 yesterday. */
export const daysAgo = (iso: string, now: number): number => Math.round((localDay(now) - localDay(Date.parse(iso))) / DAY_MS);

/** "14:05", local time. */
export const timeLabel = (iso: string) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

export interface RunRow<T = ChatMsg> { msg: T; /** Same sender just before, within RUN_GAP_MS: sits closer. */ tight: boolean; /** Last of its run: carries the tail. */ tail: boolean }
export interface DayGroup<T = ChatMsg> { key: string; label: string; rows: RunRow<T>[] }

/** A notice that may fold with an identical neighbour: the bot's plain text, nothing to open, answer or follow up on. */
export const noticeKey = (m: ChatMsg): string | null =>
  m.from === "owner" || m.media || m.replyTo || m.buttons.length > 0 || m.status === "dropped" ? null : `${m.status}\n${m.text}`;

/** Messages (ascending) in day groups, each row marked as a run member and as the run's tail; `senderOf` says who sent one. */
export function groupRuns<T extends { at: string; from?: string }>(msgs: readonly T[], now: number, senderOf: (m: T) => string | undefined = (m) => m.from): DayGroup<T>[] {
  const days: DayGroup<T>[] = [];
  const joins = (a: T | undefined, b: T | undefined) =>
    !!a && !!b && senderOf(a) === senderOf(b) && dayKey(a.at) === dayKey(b.at) && Math.abs(Date.parse(b.at) - Date.parse(a.at)) <= RUN_GAP_MS;
  msgs.forEach((msg, i) => {
    const key = dayKey(msg.at);
    if (days.at(-1)?.key !== key) days.push({ key, label: dayLabel(msg.at, now), rows: [] });
    days.at(-1)!.rows.push({ msg, tight: joins(msgs[i - 1], msg), tail: !joins(msg, msgs[i + 1]) });
  });
  return days;
}

/** True when the scroll box is within `px` of its bottom. */
export const nearBottom = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }, px = JUMP_PX) =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= px;

/** `text` cut into parts, the ones matching `q` (any case) marked. */
export function matchParts(text: string, q: string): { text: string; hit: boolean }[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [{ text, hit: false }];
  const parts: { text: string; hit: boolean }[] = [];
  const lower = text.toLowerCase();
  let at = 0;
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, at)) {
    if (i > at) parts.push({ text: text.slice(at, i), hit: false });
    parts.push({ text: text.slice(i, i + needle.length), hit: true });
    at = i + needle.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}

/** Kept messages and the outbox as one ascending list, without duplicates, capped at the newest `max`. */
export function mergeMessages(old: readonly TgHistoryItem[], incoming: readonly TgHistoryItem[], max = LIST_MAX): TgHistoryItem[] {
  const byId = new Map(old.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-max);
}

/** The rows to show: the kept messages, then what still waits in the outbox. */
export const chatRows = (page: Pick<TgHistoryPage, "messages" | "queued">): ChatMsg[] => [
  ...page.messages,
  ...page.queued.map((q): ChatMsg => ({ ...q, from: "bot", replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: "queued" })),
];

/** The widget's collapsed line: "14:05 · <snippet>", "Not linked", or nothing. */
export function widgetMeta(page: TgHistoryPage | null): string {
  if (!page || page.hostDown) return "";
  if (!page.linked) return SAY().notLinked;
  const last = chatRows(page).at(-1);
  if (!last) return "";
  const text = (last.text || (last.media ? mediaLabel(last.media) : "")).replace(/\s+/g, " ").trim();
  return `${timeLabel(last.at)} · ${text.length > 40 ? `${text.slice(0, 39)}…` : text}`;
}

/** True when one more older page would pass LIST_MAX: the list stops there and search reaches the rest. */
export const atCap = (msgs: readonly unknown[]) => msgs.length + PAGE_LIMIT > LIST_MAX;

export interface HistoryState { page: TgHistoryPage | null; messages: TgHistoryItem[]; error: string | null; loading: boolean; older: boolean }

/** What is held between visits; `at` is the name the messages were read under. */
type Kept = Pick<HistoryState, "page" | "messages">;
type State = HistoryState & { at?: string };

/** The conversation: the newest page (or the search results for `q`), new ones every `pollMs` (`after=<id>`), older pages on `loadOlder`. */
export function useTelegramHistory(q: string, limit = PAGE_LIMIT, pollMs = TELEGRAM_POLL_MS) {
  // Private messages: held between pages only.
  const name = `page:telegram.history?limit=${limit}&q=${encodeURIComponent(q)}`;
  const [state, setState] = useState<State>(() => {
    const kept = peek(heldKey(name))?.data as Kept | undefined;
    return { page: null, messages: [], error: null, loading: true, older: false, ...kept, ...(kept ? { at: name } : {}) };
  });
  useEffect(() => {
    if (state.at && state.page && !state.page.hostDown) hold(state.at, { page: state.page, messages: state.messages } satisfies Kept);
  }, [state.at, state.page, state.messages]);
  const last = useRef<TgHistoryItem[]>([]);
  last.current = state.messages;
  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }));
    try {
      const page = await fetchPage({ limit, q: q || undefined });
      // A stopped host answers with no messages: the ones on screen stay.
      setState((s) => ({ page, messages: page.hostDown ? s.messages : page.messages, at: name, error: null, loading: false, older: false }));
    } catch (err) { setState((s) => ({ ...s, error: whyFailed(err), loading: false })); }
  }, [q, limit, name]);
  const poll = useCallback(async () => {
    if (q) return; // search results stay put until the query changes
    const after = last.current.at(-1)?.id;
    if (after === undefined) return load();
    const page = await fetchPage({ after, limit: PAGE_LIMIT });
    setState((s) => ({ ...s, page: { ...page, more: s.page?.more ?? false }, messages: mergeMessages(s.messages, page.messages), error: null }));
  }, [q, load]);
  const loadOlder = useCallback(async () => {
    const before = last.current[0]?.id;
    if (before === undefined || atCap(last.current)) return;
    setState((s) => ({ ...s, older: true }));
    try {
      const page = await fetchPage({ before, limit: PAGE_LIMIT, q: q || undefined });
      setState((s) => ({ ...s, older: false, page: s.page && { ...s.page, more: page.more }, messages: mergeMessages(s.messages, page.messages) }));
    } catch (err) { setState((s) => ({ ...s, older: false, error: whyFailed(err) })); }
  }, [q]);
  useEffect(() => { void load(); return startVisiblePoll(poll, pollMs); }, [load, poll, pollMs]);
  return { ...state, reload: load, poll, loadOlder };
}
