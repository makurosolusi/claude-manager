import { CHATS_BEAT_MS, type ChatMessage, type ChatRow, type ChatsState, type LinkBody } from "../../chats/chats.types.ts";
import { clearDrafts } from "./chat.draft.ts";
import { CHATS_SAY } from "./chats.say.ts";
import { chatsTroubleOf, codeOf, sendFailed, type ChatsApi, type ChatsTrouble } from "./chats.client.ts";
import { looking } from "./people.scroll.ts";
import { sendKey } from "./people.store.ts";
import type { ShownMessage } from "./people.text.ts";
import { startVisiblePoll, type PollTimers } from "./poll.visible.ts";

// The page's one copy of the owner's Telegram conversations. The card, the phone's layer and the large layer read it, so it asks once
// however many of them are open. Everything stays in memory: nothing of it is written to this browser.

/** While he signs in or the first list is on its way. */
export const QUICK_MS = 2_000;
/** While an agent's browser hides them. */
export const WATCHED_MS = 10_000;
/** "Read" goes out at most this often. */
export const READ_GAP_MS = 1_000;
export const PHOTOS_MAX = 40;
/** Older pages fetched at most to reach one message. */
const REACH_PAGES = 20;
/** With more unread ones than this a conversation opens at its newest message. */
const UNREAD_REACH = 200;
/** How the draft keys of these conversations begin (chatDraftKeyOf in chats.thread.tsx). */
const DRAFTS = "tg:";
/** The typing box saves once more as it leaves; after this long it has. */
const DRAFTS_GONE_MS = 500;
/** Reads repeated at most because he wrote meanwhile. */
const STEADY_TRIES = 4;
const QUOTE_CHARS = 200;
/** A try that found no connection is repeated by itself for this long after he sent it. */
export const RESEND_FOR_MS = 120_000;
/** The pauses between those tries; the last one repeats. */
export const RESEND_MS = [2_000, 5_000, 10_000, 15_000] as const;
const RESEND_CODES: ReadonlySet<string | undefined> = new Set(["unsure", "offline", "network"]);
const QUICK_STEPS: ReadonlySet<ChatsState["step"]> = new Set(["start", "scan", "password", "connecting"]);

export type ShownChatMessage = ChatMessage & Pick<ShownMessage, "local">;
export interface ChatThread {
  chat: string;
  row: ChatRow | null;
  /** Oldest first; his messages still on their way are last. */
  messages: readonly ShownChatMessage[];
  /** Null also when it is further back than what is loaded. */
  firstUnread: number | null;
  /** It came back by itself after it was hidden; he may be busy elsewhere. */
  returned?: boolean;
  /** False until the first page is here. */
  loaded: boolean;
  more: boolean;
  older: boolean;
  /** Telegram refused his message: he may not write here. */
  noWrite: boolean;
  trouble: ChatsTrouble | null;
}
export interface ChatsView {
  /** Null until the first answer. */
  state: ChatsState | null;
  trouble: ChatsTrouble | null;
  /** When the list last came, told with a trouble. */
  okAt: number | null;
  /** The open conversation. */
  thread: ChatThread | null;
  /** Object URLs of the round pictures, by `faceKey`. */
  faces: ReadonlyMap<string, string>;
  /** The conversations that hold a message that failed; "unsure": all of those may have been sent. */
  unsent?: ReadonlyMap<string, "failed" | "unsure">;
}

interface Pending {
  view: ShownChatMessage; key: string; re: number | null;
  /** The newest message known when he wrote it. */
  after: number;
  /** Once nobody could say whether it was sent; so until it is. */
  unsure: boolean;
  /** When he sent it, or pressed Try again. */
  asked: number;
  /** A try is running now. */
  posting?: boolean;
}

const NOTHING: ChatsView = { state: null, trouble: null, okAt: null, thread: null, faces: new Map() };
const REAL_TIMERS: PollTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** The new list with the old object wherever nothing changed, so only changed rows draw again; the old list when all of it is as before. */
function keep<T extends { id: string }>(prev: readonly T[], next: readonly T[]): readonly T[] {
  const known = new Map(prev.map((x) => [x.id, x]));
  const out = next.map((x) => { const old = known.get(x.id); return old && same(old, x) ? old : x; });
  return out.length === prev.length && out.every((x, i) => x === prev[i]) ? prev : out;
}
/** `chat`'s picture; a new picture is a new key. */
export const faceKey = (chat: Pick<ChatRow, "id" | "avatar">): string | null => (chat.avatar === null ? null : `${chat.id}@${chat.avatar}`);
export const rowsOf = (s: ChatsState | null): readonly ChatRow[] => (s?.step === "ready" ? s.chats : []);

/** The newest page over what is loaded: it decides everything from its first message on; older ones stay when it reaches them. */
export function mergeChatPage(prev: readonly ChatMessage[], page: readonly ChatMessage[], more: boolean, prevMore: boolean): { messages: readonly ChatMessage[]; more: boolean } {
  const from = page[0]?.seq ?? 0;
  const older = more && prev.some((m) => m.seq >= from) ? prev.filter((m) => m.seq < from) : [];
  return { messages: keep(prev, [...older, ...page]), more: older.length ? prevMore : more };
}

export class ChatsStore {
  private view = NOTHING;
  private listeners = new Set<() => void>();
  private watchers = 0;
  private stopPoll: (() => void) | null = null;
  private pace = CHATS_BEAT_MS;
  private running: Promise<void> | null = null;
  private again = false;
  private okAt: number | null = null;
  /** Grows when he opens, leaves or loses a conversation: an answer that belongs to an earlier visit is dropped. */
  private visit = 0;
  /** Grows when everything is forgotten: a picture asked for before that is dropped. */
  private life = 0;
  private reading = false;
  /** The conversation that opens again when an agent's browser no longer hides them. */
  private comeback: string | null = null;
  private pending = new Map<string, Pending[]>();
  /** Ids of messages known to belong to one he sent here. */
  private arrived = new Set<string>();
  private queue = new Map<string, Promise<void>>();
  private writing = new Set<Promise<unknown>>();
  private writes = 0;
  private readTo = -1;
  private wanted = -1;
  private readTimer: unknown;
  private askedFaces = new Set<string>();
  private photos = new Map<string, Blob>();

  constructor(
    private readonly api: ChatsApi,
    private readonly poll: typeof startVisiblePoll = startVisiblePoll,
    private readonly timers: PollTimers = REAL_TIMERS,
    private readonly looks: () => boolean = looking,
  ) {}

  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  snapshot = (): ChatsView => this.view;
  get watched(): boolean { return this.watchers > 0; }
  private set(patch: Partial<ChatsView>): void {
    this.view = { ...this.view, ...patch };
    for (const fn of this.listeners) fn();
  }
  private setThread(patch: Partial<ChatThread>): void {
    if (this.view.thread) this.set({ thread: { ...this.view.thread, ...patch } });
  }

  /** One place that shows the chats. Asking starts with the first and ends with the last. */
  watch(): () => void {
    if (++this.watchers === 1) this.arm();
    void this.changed();
    return () => {
      if (--this.watchers) return;
      this.stopPoll?.();
      this.stopPoll = null;
    };
  }
  private arm(): void {
    this.stopPoll?.();
    this.stopPoll = this.poll(this.changed, this.pace);
  }
  private setPace(): void {
    const step = this.view.state?.step;
    const pace = step && QUICK_STEPS.has(step) ? QUICK_MS : this.view.trouble?.kind === "watched" ? WATCHED_MS : CHATS_BEAT_MS;
    if (pace === this.pace) return;
    this.pace = pace;
    if (this.stopPoll) this.arm();
  }

  /** Something changed: asks for the list, and for the open conversation when it is another one than shown. Calls during an answer become one more round. */
  changed = (): Promise<void> => {
    if (this.running) { this.again = true; return this.running; }
    const run = async () => {
      do {
        this.again = false;
        await this.loadState();
        await this.loadThread(false);
      } while (this.again && this.watchers > 0);
    };
    this.running = run().finally(() => { this.running = null; });
    return this.running;
  };

  /** An answer none of his writes crossed, so an old one never takes back what he just sent or read. */
  private async steady<T>(get: () => Promise<T>): Promise<T> {
    for (let i = 1; ; i++) {
      await Promise.allSettled([...this.writing]);
      const before = this.writes;
      const answer = await get();
      if (before === this.writes || i >= STEADY_TRIES) return answer;
    }
  }
  private write<T>(job: () => Promise<T>): Promise<T> {
    this.writes++;
    const run = job().finally(() => { this.writes++; this.writing.delete(run); });
    this.writing.add(run);
    return run;
  }

  private async loadState(): Promise<void> {
    try {
      this.take(await this.steady(() => this.api.state()));
    } catch (e) {
      this.failed(e, (trouble) => this.set({ trouble, okAt: this.okAt }));
    }
  }
  private take(next: ChatsState): void {
    this.okAt = Date.now();
    const old = this.view.state;
    // Signed out, here or on his phone: nothing of the account stays.
    if (next.step === "unlinked" || (next.step === "trouble" && !next.linked)) this.forget();
    const state = next.step === "ready" ? { ...next, chats: keep(rowsOf(old), next.chats) as ChatRow[] } : next;
    if (!same(old, state) || this.view.trouble) this.set({ state, trouble: null });
    const row = rowsOf(state).find((r) => r.id === this.view.thread?.chat);
    if (row && row !== this.view.thread!.row) this.setThread({ row });
    if (state.step === "ready") this.dropFaces(new Set(state.chats.map(faceKey)));
    this.setPace();
    if (state.step === "ready" && this.comeback !== null) this.open(this.comeback, true);
  }
  /** Privacy mode takes everything away, an agent's browser what can be read; any other failure is told by `say`. */
  private failed(e: unknown, say: (trouble: ChatsTrouble) => void): void {
    const trouble = chatsTroubleOf(e);
    if (trouble.kind === "watched") return this.hide();
    if (trouble.kind !== "privacy" && trouble.kind !== "absent") return say(trouble);
    this.forget();
    this.set({ state: null, trouble });
    this.setPace();
  }
  /** Messages on their way or failed stay, and which conversation was open. */
  private hide(): void {
    const chat = this.view.thread?.chat ?? this.comeback;
    this.clear();
    this.comeback = chat;
    if (this.view.state || this.view.trouble?.kind !== "watched") this.set({ state: null, trouble: { kind: "watched" } });
    this.setPace();
  }
  /** Also the messages on their way are gone; his unsent draft is not here but in the draft module. */
  private forget(): void {
    this.clear();
    this.pending.clear();
    this.arrived.clear();
    this.tellUnsent();
  }
  /** Conversations and pictures are gone. */
  private clear(): void {
    this.life++;
    this.back();
    this.photos.clear();
    this.askedFaces.clear();
    this.dropFaces(new Set());
  }

  // ------------------------------------------------------------ the open conversation

  /** Opens it. The same one again changes nothing. */
  open(chat: string, returned = false): void {
    if (this.view.thread?.chat === chat) return;
    this.leave();
    this.set({ thread: {
      chat, row: rowsOf(this.view.state).find((r) => r.id === chat) ?? null, messages: this.withPending(chat, []),
      firstUnread: null, returned, loaded: false, more: false, older: false, noWrite: false, trouble: null,
    } });
    void this.loadThread(true);
  }
  back = (): void => {
    this.leave();
    if (this.view.thread) this.set({ thread: null });
  };
  private leave(): void {
    this.visit++;
    this.comeback = null;
    this.reading = false;
    this.readTo = this.wanted = -1;
    this.stopReadTimer();
  }

  private kept = (): ChatMessage[] => (this.view.thread?.messages ?? []).filter((m) => !m.local);
  private withPending(chat: string, messages: readonly ChatMessage[]): readonly ShownChatMessage[] {
    const mine = this.pending.get(chat) ?? [];
    return mine.length ? [...messages, ...mine.map((p) => p.view)] : messages;
  }
  /** `always`: it was just opened. Otherwise only when the list says that it changed, or the last try failed. */
  private async loadThread(always: boolean): Promise<void> {
    const t = this.view.thread;
    if (!t || this.reading) return;
    const listed = rowsOf(this.view.state).find((r) => r.id === t.chat);
    if (!always && !t.trouble && (!listed || listed.rev === this.shownRev)) return;
    const visit = this.visit;
    this.reading = true;
    try {
      const a = await this.steady(() => this.api.page(t.chat));
      if (visit !== this.visit) return;
      this.shownRev = a.chat.rev;
      const was = this.view.thread!;
      const { messages, more } = mergeChatPage(this.kept(), a.messages, a.more, was.more);
      const { firstUnread } = a;
      const far = firstUnread !== null && more && (messages[0]?.seq ?? 0) > firstUnread;
      this.claim(t.chat, messages);
      this.setThread({ row: was.row && same(was.row, a.chat) ? was.row : a.chat, messages: this.withPending(t.chat, messages), more, firstUnread: far ? null : firstUnread, trouble: null });
      if (was.loaded) return;
      // The first look starts at the first unread message, unless that is too far back.
      const reached = far && a.chat.unread <= UNREAD_REACH && ((await this.reach((m) => m.seq <= firstUnread)) || !this.view.thread?.more);
      if (visit === this.visit) this.setThread({ loaded: true, ...(reached && { firstUnread }) });
    } catch (e) {
      if (visit === this.visit) this.failed(e, (trouble) => this.setThread({ trouble }));
    } finally {
      if (visit === this.visit) this.reading = false;
    }
  }
  /** `rev` of the page that is shown. */
  private shownRev = -1;

  /** One page further back. Asked again while a page is on its way, it answers with that one. */
  older = (): Promise<void> => {
    if (this.paging?.visit === this.visit) return this.paging.run;
    const paging = { visit: this.visit, run: this.pageBack().finally(() => { if (this.paging === paging) this.paging = null; }) };
    this.paging = paging;
    return paging.run;
  };
  private paging: { visit: number; run: Promise<void> } | null = null;
  private async pageBack(): Promise<void> {
    const t = this.view.thread;
    const first = this.kept()[0];
    if (!t || !t.more || !first) return;
    const visit = this.visit;
    this.setThread({ older: true });
    try {
      const a = await this.api.page(t.chat, first.seq);
      if (visit !== this.visit) return;
      const now = this.kept();
      this.setThread({ messages: this.withPending(t.chat, [...a.messages.filter((m) => m.seq < (now[0]?.seq ?? Infinity)), ...now]), more: a.more });
    } catch (e) {
      if (visit === this.visit) this.failed(e, (trouble) => this.setThread({ trouble }));
    } finally {
      if (visit === this.visit) this.setThread({ older: false });
    }
  }
  /** Loads back until a message fits; false when none does. */
  async reach(fits: (m: ShownChatMessage) => boolean): Promise<boolean> {
    const visit = this.visit;
    for (let i = 0; i <= REACH_PAGES; i++) {
      const t = this.view.thread;
      if (!t || visit !== this.visit) return false;
      if (t.messages.some(fits)) return true;
      if (!t.more || t.trouble || i === REACH_PAGES) return false;
      await this.older();
    }
    return false;
  }

  /** Everything up to `seq` was on his screen. The newest one goes out, at most once in READ_GAP_MS, and only while he looks. */
  seen(chat: string, seq: number): void {
    if (this.view.thread?.chat !== chat || !this.looks()) return;
    this.wanted = Math.max(this.wanted, seq);
    if (this.readTimer === undefined) this.sendRead();
  }
  private sendRead(): void {
    const chat = this.view.thread?.chat;
    if (chat === undefined || this.wanted <= this.readTo || !this.looks()) return;
    const visit = this.visit;
    const before = this.readTo;
    const upTo = (this.readTo = this.wanted);
    this.nextRead(READ_GAP_MS);
    this.write(() => this.api.read(chat, upTo)).then(() => this.changed(), (e: unknown) => {
      // Not worth a sentence on the screen: it goes out again with the slow beat, not every second while Telegram is away.
      if (visit === this.visit) { this.readTo = before; this.nextRead(CHATS_BEAT_MS); }
      this.failed(e, () => {});
    });
  }
  private nextRead(ms: number): void {
    this.stopReadTimer();
    this.readTimer = this.timers.set(() => { this.readTimer = undefined; this.sendRead(); }, ms);
  }
  private stopReadTimer(): void {
    if (this.readTimer !== undefined) this.timers.clear(this.readTimer);
    this.readTimer = undefined;
  }

  // ------------------------------------------------------------ sending

  /** Shows it at once and sends it after the ones before it. */
  send(chat: string, text: string, re: ShownChatMessage | null = null): void {
    const key = sendKey();
    const view: ShownChatMessage = {
      id: key, mine: true, seq: Number.MAX_SAFE_INTEGER, at: Date.now(), kind: "msg", text, state: "waiting", file: null,
      quote: re && { id: re.id, mine: re.mine, text: re.text.slice(0, QUOTE_CHARS), fileName: re.media?.name ?? null, gone: false },
      from: null, quoteFrom: re?.from?.name ?? null, quoteMedia: re?.file ? "photo" : re?.media?.kind ?? null, forwarded: null, edited: false, media: null, event: null,
      local: { key, progress: null, error: null, url: null },
    };
    const row = rowsOf(this.view.state).find((r) => r.id === chat);
    const newest = this.view.thread?.chat === chat ? this.kept().at(-1) : undefined;
    const item: Pending = { view, key, re: re?.seq ?? null, after: Math.max(row?.last?.seq ?? 0, newest?.seq ?? 0), unsure: false, asked: Date.now() };
    this.setPending(chat, [...(this.pending.get(chat) ?? []), item]);
    this.enqueue(chat, item);
  }
  /** "Try again": with the key of the first time, so Telegram never gets it twice. */
  retry(chat: string, key: string): void {
    const item = this.pending.get(chat)?.find((p) => p.key === key);
    if (item?.view.state !== "failed") return;
    item.asked = Date.now();
    this.mark(chat, item, "waiting", null);
    this.enqueue(chat, item);
  }
  discard(chat: string, key: string): void {
    this.setPending(chat, (this.pending.get(chat) ?? []).filter((p) => p.key !== key));
  }
  private setPending(chat: string, list: Pending[]): void {
    this.pending.set(chat, list);
    if (this.view.thread?.chat === chat) this.setThread({ messages: this.withPending(chat, this.kept()) });
    this.tellUnsent();
  }
  private tellUnsent(): void {
    const unsent = new Map<string, "failed" | "unsure">();
    for (const [chat, list] of this.pending) {
      const failed = list.filter((p) => p.view.state === "failed");
      if (failed.length) unsent.set(chat, failed.every((p) => p.unsure) ? "unsure" : "failed");
    }
    if (!same([...(this.view.unsent ?? [])], [...unsent])) this.set({ unsent });
  }
  private mark(chat: string, item: Pending, state: "waiting" | "failed", error: string | null): void {
    item.view = { ...item.view, state, local: { ...item.view.local!, error, unsure: state === "failed" && item.unsure, note: null } };
    this.setPending(chat, this.pending.get(chat) ?? []);
  }
  /** The quiet line under one that waits for its next try. */
  private note(chat: string, item: Pending, note: string): void {
    item.view = { ...item.view, local: { ...item.view.local!, note } };
    this.setPending(chat, this.pending.get(chat) ?? []);
  }
  /** One that may have been sent and stands in `messages` after all is not shown a second time. */
  private claim(chat: string, messages: readonly ChatMessage[]): void {
    const list = this.pending.get(chat) ?? [];
    const left = list.filter((p) => {
      if (!p.unsure || p.posting) return true;
      const there = messages.find((m) => m.mine && m.seq > p.after && m.text === p.view.text && !this.arrived.has(m.id));
      if (there) this.arrived.add(there.id);
      return !there;
    });
    if (left.length !== list.length) this.setPending(chat, left);
  }
  private enqueue(chat: string, item: Pending): void {
    this.queue.set(chat, (this.queue.get(chat) ?? Promise.resolve()).then(() => this.deliver(chat, item)));
  }
  /** Tries until it is sent, refused for good, or RESEND_FOR_MS are over. The same key each time, so Telegram never gets it twice. */
  private async deliver(chat: string, item: Pending): Promise<void> {
    const gone = () => !this.pending.get(chat)?.includes(item); // discarded, claimed, or signed out
    const post = () => {
      item.posting = true;
      return this.api.send(chat, { text: item.view.text, key: item.key, ...(item.re === null ? {} : { re: item.re }) }).finally(() => { item.posting = false; });
    };
    for (let tries = 0; !gone(); tries++) {
      try {
        const { message } = await this.write(post);
        this.arrived.add(message.id);
        this.pending.set(chat, (this.pending.get(chat) ?? []).filter((p) => p !== item));
        if (this.view.thread?.chat === chat) {
          const kept = this.kept();
          this.setThread({ messages: this.withPending(chat, kept.some((m) => m.id === message.id) ? kept : [...kept, message]) });
        }
        void this.changed();
        return;
      } catch (e) {
        if (gone()) return;
        const code = codeOf(e);
        if (code === "unsure" || code === "network") item.unsure = true;
        const again = RESEND_CODES.has(code) && Date.now() - item.asked < RESEND_FOR_MS;
        if (!again) {
          this.failed(e, () => { if (code === "no-write" && this.view.thread?.chat === chat) this.setThread({ noWrite: true }); });
          if (gone()) return; // privacy mode took it
          this.mark(chat, item, "failed", item.unsure ? CHATS_SAY().maybeSent : sendFailed(e));
        }
        if (this.view.thread?.chat === chat) this.claim(chat, this.kept()); // a read during the try may have brought it
        if (!again || gone()) return;
        this.note(chat, item, item.unsure ? CHATS_SAY().checking : CHATS_SAY().waitingLine);
        await new Promise<void>((done) => { this.timers.set(done, RESEND_MS[Math.min(tries, RESEND_MS.length - 1)]!); });
      }
    }
  }

  // ------------------------------------------------------------ signing in and out

  /** These reject with the server's refusal: the part that asked says it. */
  link = async (body: LinkBody): Promise<void> => this.take(await this.write(() => this.api.link(body)));
  password = async (password: string): Promise<void> => this.take(await this.write(() => this.api.password(password)));
  /** Signs out, or ends a sign-in. Only a linked account leaves drafts behind. */
  unlink = async (): Promise<void> => {
    const s = this.view.state;
    const linked = s?.step === "ready" || s?.step === "connecting" || (s?.step === "trouble" && s.linked);
    this.take(await this.write(() => this.api.unlink()));
    if (!linked) return;
    clearDrafts(DRAFTS);
    this.timers.set(() => clearDrafts(DRAFTS), DRAFTS_GONE_MS);
  };

  // ------------------------------------------------------------ pictures

  /** Asks once for a round picture; it appears in `faces`. */
  wantFace(chat: Pick<ChatRow, "id" | "avatar">): void {
    const key = faceKey(chat);
    if (key === null || this.askedFaces.has(key)) return;
    this.askedFaces.add(key);
    const life = this.life;
    this.api.avatar(chat.id, chat.avatar!).then((blob) => {
      if (life !== this.life || !this.askedFaces.has(key)) return; // forgotten, or he has another picture now
      this.set({ faces: new Map(this.view.faces).set(key, URL.createObjectURL(blob)) });
    }, (e: unknown) => {
      if (life !== this.life) return;
      // The initials stay. Only an unanswered call is worth another try.
      const { kind } = chatsTroubleOf(e);
      if (kind === "watched") this.hide();
      else if (kind === "offline") this.askedFaces.delete(key);
    });
  }
  private dropFaces(stay: ReadonlySet<string | null>): void {
    for (const key of this.askedFaces) if (!stay.has(key)) this.askedFaces.delete(key);
    const gone = [...this.view.faces].filter(([key]) => !stay.has(key));
    if (!gone.length) return;
    this.set({ faces: new Map([...this.view.faces].filter(([key]) => stay.has(key))) });
    for (const [, url] of gone) URL.revokeObjectURL(url);
  }
  /** A photo's bytes, the last PHOTOS_MAX kept. PeoplePicture makes the object URL from them and frees it itself. */
  photo = async (file: string): Promise<Blob> => {
    const life = this.life;
    const blob = this.photos.get(file) ?? (await this.api.photo(file));
    if (life !== this.life) return blob;
    this.photos.delete(file); // to the end: the one used last goes last
    this.photos.set(file, blob);
    if (this.photos.size > PHOTOS_MAX) this.photos.delete(this.photos.keys().next().value!);
    return blob;
  };
}
