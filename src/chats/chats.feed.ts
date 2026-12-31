import type { FileDownloadLocation, Message } from "@mtcute/core";
import { chatOf, isBroadcast, isChannelId, lastOf, messageOf, quoteFrom, type MapContext, type MappedChat } from "./chats.map.ts";
import { ChatsFail, logKind, type ChatsClient, type ChatsEvents, type MutedByDefault } from "./chats.mtcute.ts";
import { CHAT_PAGE, CHATS_MAX, type ChatMessage, type ChatPage, type ChatRow } from "./chats.types.ts";

// His conversations, in memory only: the list, and the newest messages of the few he opened. Telegram's updates keep both right;
// nothing here connects or waits, it gets a `call` that does.

/** Dialogs looked through for CHATS_MAX that are listed: somebody with many channels still gets his people. */
const DIALOGS_MAX = 200;
/** Opened conversations kept, and messages of each. */
export const PAGES_MAX = 10;
export const PAGE_KEEP = 200;
/** Where photos and stills of shown messages are at Telegram, so opening one does not ask for its message again. */
const PLACES_MAX = 1000;
/** Changes that need Telegram's own count are asked for together. */
const REFETCH_MS = 300;

/** Runs `fn` on a connected client, or throws a ChatsFail. */
export type Call = <T>(fn: (c: ChatsClient) => Promise<T>) => Promise<T>;

type Chat = Omit<MappedChat, "row"> & { row: ChatRow; /** Telegram's order of the pinned ones. */ pin: number };
interface Page {
  /** Oldest first. */
  messages: ChatMessage[];
  more: boolean;
  /** Being read: what happens meanwhile is applied after. */
  waiting: ((p: Page) => void)[] | null;
  /** Updates may have been missed: read again when it can be. */
  stale: boolean;
  loading: Promise<void> | null;
}
/** Chats that changed while the list was read. `named`: only the number is known, so it may be one that is never listed. */
interface Touched { wrote: Set<number>; named: Set<number> }
export interface Listing { chats: MappedChat[]; quiet: MutedByDefault; touched: Touched }

export const noChat = (): ChatsFail => new ChatsFail("no-chat", "This conversation is not in the list.");
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function createFeed(o: { call: Call; changed: () => void; refetchMs?: number }) {
  let chats: Map<string, Chat> | null = null;
  const pages = new Map<string, Page>(); // in order of use, the last one newest
  const places = new Map<string, FileDownloadLocation>();
  let selfId = 0;
  let quiet: MutedByDefault = { people: false, groups: false };
  // Above every number an earlier run of the server gave out, as an open page may still hold one.
  let rev = Date.now();
  let reading: Touched | null = null;
  const asked = new Set<number>();
  let askTimer: ReturnType<typeof setTimeout> | null = null;

  const chatFor = (id: string): Chat => chats?.get(id) ?? (() => { throw noChat(); })();
  const bump = (c: Chat) => { c.row.rev = ++rev; };
  const patchLast = (c: Chat, over: Partial<NonNullable<ChatRow["last"]>>) => { if (c.row.last) c.row = { ...c.row, last: { ...c.row.last, ...over } }; };

  function sorted(): Chat[] {
    return [...(chats?.values() ?? [])].sort((a, b) => Number(b.row.pinned) - Number(a.row.pinned) || (a.row.pinned ? a.pin - b.pin : (b.row.last?.at ?? 0) - (a.row.last?.at ?? 0)));
  }

  function onPage(id: string, fn: (p: Page) => void): void {
    const p = pages.get(id);
    if (p?.waiting) p.waiting.push(fn);
    else if (p) fn(p);
  }

  function mapped(m: Message, ctx: MapContext) {
    const out = messageOf(m, ctx);
    if (out.photoAt) { // a photo, or the still of something else
      const key = `${ctx.chat}/${m.id}`;
      places.delete(key);
      places.set(key, out.photoAt);
      if (places.size > PLACES_MAX) places.delete(places.keys().next().value!);
    }
    return out;
  }

  /** Messages of one answer, oldest first, their quotes filled from each other, from `known`, or by one more question. */
  async function read(raw: readonly Message[], c: Chat, client: ChatsClient, known: readonly ChatMessage[] = []): Promise<ChatMessage[]> {
    const all = raw.map((m) => mapped(m, c.ctx)).sort((a, b) => a.message.seq - b.message.seq);
    const byId = new Map([...known, ...all.map((x) => x.message)].map((m) => [m.seq, m]));
    const missing = [...new Set(all.flatMap((x) => (x.re !== null && !byId.has(x.re) ? [x.re] : [])))];
    if (missing.length) for (const m of await client.messages(c.ctx.chat, missing)) if (m) byId.set(m.id, mapped(m, c.ctx).message);
    return all.map((x) => (x.re === null ? x.message : quoteFrom(x.message, byId.get(x.re) ?? null, c.ctx.group)));
  }

  /** `limit` messages before one, or the newest; one more is asked for to know whether that is all. */
  async function fetchPage(c: Chat, client: ChatsClient, limit: number, before?: number): Promise<{ messages: ChatMessage[]; more: boolean }> {
    const raw = await client.history(c.ctx.chat, { before, limit: limit + 1 });
    const newest = [...raw].sort((a, b) => b.id - a.id);
    return { messages: await read(newest.slice(0, limit), c, client), more: raw.length > limit };
  }

  // ---------------------------------------------------------------- the list

  function add(m: MappedChat, pin: number, old: Chat | undefined): Chat {
    const c: Chat = { ...m, row: { ...m.row, rev: old?.row.rev ?? ++rev }, pin };
    if (old && !same([old.row, old.readIn, old.ctx], [c.row, c.readIn, c.ctx])) bump(c);
    return c;
  }

  /** Asks for these conversations as Telegram counts them, once for all that change close together. */
  function refetch(ids: Iterable<number>): void {
    for (const id of ids) asked.add(id);
    if (asked.size) askTimer ??= setTimeout(() => {
      askTimer = null;
      const now = [...asked];
      asked.clear();
      o.call((c) => c.dialogsOf(now)).then((got) => replace(now, got.map((d) => d && chatOf(d, selfId, quiet))), (err) => logKind("read changed conversations", err));
    }, o.refetchMs ?? REFETCH_MS);
  }

  function dropAsked(): void {
    asked.clear();
    if (askTimer) clearTimeout(askTimer);
    askTimer = null;
  }

  function replace(ids: number[], got: (MappedChat | null)[]): void {
    if (!chats) return;
    ids.forEach((n, i) => {
      const id = String(n);
      const old = chats!.get(id);
      const m = got[i];
      if (m) chats!.set(id, add(m, old?.pin ?? Infinity, old));
      else if (chats!.delete(id)) pages.delete(id);
    });
    for (const c of sorted().slice(CHATS_MAX)) chats.delete(c.row.id);
    o.changed();
  }

  // ---------------------------------------------------------------- what Telegram tells

  /** A new message, also one he just sent from here. */
  function put(m: Message): void {
    if (isBroadcast(m.chat)) return;
    const c = chats?.get(String(m.chat.id));
    reading?.wrote.add(m.chat.id);
    if (!c) {
      if (chats) refetch([m.chat.id]);
      return;
    }
    const { message, re } = mapped(m, c.ctx);
    const isNew = message.seq > (c.row.last?.seq ?? 0);
    if (isNew) c.row = { ...c.row, last: lastOf(message), unread: c.row.unread + (!message.mine && message.seq > c.readIn ? 1 : 0) };
    onPage(c.row.id, (p) => {
      const target = re === null ? null : p.messages.find((x) => x.seq === re);
      p.messages = [...p.messages.filter((x) => x.seq !== message.seq), target ? quoteFrom(message, target, c.ctx.group) : message].sort((a, b) => a.seq - b.seq);
      if (p.messages.length > PAGE_KEEP) Object.assign(p, { messages: p.messages.slice(-PAGE_KEEP), more: true });
      if (re !== null && !target) lookUpQuote(c.row.id, message.seq, re);
    });
    bump(c);
    o.changed();
  }

  /** The quoted message is older than the page: shown as soon as it is here. */
  function lookUpQuote(id: string, seq: number, re: number): void {
    const { ctx } = chatFor(id);
    o.call((client) => client.messages(ctx.chat, [re])).then(([m]) => {
      const c = chats?.get(id);
      if (!c) return;
      const target = m ? mapped(m, ctx).message : null;
      onPage(id, (p) => { p.messages = p.messages.map((x) => (x.seq === seq ? quoteFrom(x, target, ctx.group) : x)); });
      bump(c);
      o.changed();
    }, (err) => logKind("read a quoted message", err));
  }

  function edited(m: Message): void {
    if (isBroadcast(m.chat)) return;
    const c = chats?.get(String(m.chat.id));
    reading?.wrote.add(m.chat.id);
    if (!c) return;
    const { message } = mapped(m, c.ctx);
    let changed = false;
    if (c.row.last?.seq === message.seq && !same(c.row.last, lastOf(message))) {
      c.row = { ...c.row, last: lastOf(message) };
      changed = true;
    }
    onPage(c.row.id, (p) => {
      p.messages = p.messages.map((x) => {
        // What it answers never changes with an edit.
        const next = x.seq === message.seq ? { ...message, quote: x.quote, quoteFrom: x.quoteFrom, quoteMedia: x.quoteMedia } : x;
        if (same(x, next)) return x; // a reaction is an edit too
        changed = true;
        return next;
      });
    });
    if (!changed && !pages.get(c.row.id)?.waiting) return;
    bump(c);
    o.changed();
  }

  function deleted(ids: number[], chat: number | null): void {
    if (chat !== null) reading?.named.add(chat);
    const gone = new Set(ids);
    const ask: number[] = [];
    let changed = false;
    for (const c of chats?.values() ?? []) {
      if (chat === null ? isChannelId(c.ctx.chat) : c.ctx.chat !== chat) continue;
      const last = c.row.last?.seq ?? 0;
      // The line before it, and how many are unread without it, only Telegram knows.
      if (gone.has(last) || (c.row.unread > 0 && ids.some((id) => id > c.readIn && id < last))) ask.push(c.ctx.chat);
      let here = false;
      onPage(c.row.id, (p) => {
        here = p.messages.some((m) => gone.has(m.seq));
        if (here) p.messages = p.messages.filter((m) => !gone.has(m.seq)).map((m) => (m.quote && gone.has(Number(m.quote.id)) ? quoteFrom(m, null, c.ctx.group) : m));
      });
      if (!here) continue;
      changed = true;
      bump(c);
    }
    refetch(ask);
    if (changed) o.changed();
  }

  function haveRead(e: { chat: number; out: boolean; upTo: number; unread: number }): void {
    reading?.named.add(e.chat);
    const c = chats?.get(String(e.chat));
    if (!c) return;
    if (!e.out) {
      if (e.upTo < c.readIn) return;
      c.readIn = e.upTo;
      c.row = { ...c.row, unread: e.unread };
    } else {
      if (e.upTo <= c.ctx.readOut) return;
      c.ctx = { ...c.ctx, readOut: e.upTo };
      if (c.row.last?.state === "sent" && c.row.last.seq <= e.upTo) patchLast(c, { state: "read" });
      onPage(c.row.id, (p) => { p.messages = p.messages.map((m) => (m.state === "sent" && m.seq <= e.upTo ? { ...m, state: "read" } : m)); });
    }
    bump(c);
    o.changed();
  }

  /** An update the library or we can't read is skipped: the list is read again every few minutes anyway. */
  const safely = <A extends unknown[]>(what: string, fn: (...a: A) => void) => (...a: A): void => {
    try {
      fn(...a);
    } catch (err) {
      logKind(what, err);
    }
  };
  const events: Pick<ChatsEvents, "message" | "edited" | "deleted" | "read"> = {
    message: safely("a new message", put), edited: safely("an edited message", edited), deleted: safely("deleted messages", deleted), read: safely("read messages", haveRead),
  };

  // ---------------------------------------------------------------- opening a conversation

  function use(id: string): Page {
    const p = pages.get(id) ?? { messages: [], more: false, waiting: null, stale: true, loading: null };
    pages.delete(id);
    pages.set(id, p);
    if (pages.size > PAGES_MAX) pages.delete(pages.keys().next().value!);
    return p;
  }

  async function load(c: Chat, p: Page): Promise<void> {
    const waiting: ((p: Page) => void)[] = (p.waiting = []);
    try {
      const { messages, more } = await o.call((client) => fetchPage(c, client, CHAT_PAGE));
      p.waiting = null;
      Object.assign(p, { messages, more, stale: false });
    } finally {
      p.waiting = null;
      p.loading = null;
      for (const fn of waiting) fn(p);
    }
  }

  /** The "3 new messages" line. When this page does not hold all of them, it goes after the last read one. */
  function firstUnread(c: Chat, shown: ChatMessage[], more: boolean): number | null {
    if (!c.row.unread) return null;
    const fresh = shown.filter((m) => !m.mine && m.seq > c.readIn);
    return fresh.length && (!more || fresh.length >= c.row.unread) ? fresh[0]!.seq : c.readIn + 1;
  }

  return {
    events,
    /** Reads the list without changing the one that is shown. */
    async read(client: ChatsClient, self: number): Promise<Listing> {
      const touched: Touched = (reading = { wrote: new Set(), named: new Set() });
      // Only whether a chat counts as muted hangs on it: without an answer the list comes as before.
      const silent = client.mutedByDefault().catch((err: unknown) => (logKind("read what is muted", err), quiet));
      const found: MappedChat[] = [];
      for await (const d of client.dialogs(DIALOGS_MAX)) {
        const c = chatOf(d, self, await silent);
        if (c) found.push(c);
        if (found.length >= CHATS_MAX) break;
      }
      return { chats: found, quiet: await silent, touched };
    },
    /** `missed`: the connection was away, so an opened conversation may lack something. */
    apply({ chats: found, quiet: now, touched }: Listing, self: number, missed: boolean): void {
      selfId = self;
      quiet = now;
      reading = null;
      const old = chats;
      chats = new Map(found.map((m, i) => [m.row.id, add(m, i, old?.get(m.row.id))]));
      for (const [id, p] of pages) {
        const c = chats.get(id);
        if (!c) pages.delete(id);
        else if (missed || (old && old.get(id)?.row.rev !== c.row.rev)) {
          p.stale = true;
          bump(c);
        }
      }
      refetch([...touched.wrote, ...[...touched.named].filter((n) => chats!.has(String(n)))]);
    },
    /** Forgets what was still to be asked: the next connection reads the whole list. */
    dropAsked,
    rows: (): ChatRow[] | null => chats && sorted().map((c) => c.row),
    chat: chatFor,
    /** `up` false: what is in memory is given instead of waiting for a connection. */
    async page(id: string, q: { before?: number; limit: number }, up: boolean): Promise<ChatPage> {
      const c = chatFor(id);
      if (q.before !== undefined) {
        const { messages, more } = await o.call((client) => fetchPage(c, client, q.limit, q.before));
        return { chat: chatFor(id).row, messages, more, firstUnread: null };
      }
      const p = use(id);
      if (p.stale && (up || !p.messages.length)) await (p.loading ??= load(c, p));
      const now = chatFor(id);
      const messages = p.messages.slice(-q.limit);
      const more = p.more || p.messages.length > messages.length;
      return { chat: now.row, messages, more, firstUnread: firstUnread(now, messages, more) };
    },
    /** Everything up to `upTo` was on his screen. Only POST /read comes here. */
    async markRead(id: string, upTo: number): Promise<number> {
      const c = chatFor(id);
      const newest = Math.max(c.row.last?.seq ?? 0, pages.get(id)?.messages.at(-1)?.seq ?? 0);
      const to = Math.min(upTo, newest); // never what came after the page was drawn
      const { marked } = c.row;
      if (to < 1 || (to <= c.readIn && !marked)) return c.row.unread;
      await o.call((client) => client.read(c.ctx.chat, to, { unmark: marked }));
      const now = chatFor(id);
      if (to > now.readIn) {
        const seen = (pages.get(id)?.messages ?? []).filter((m) => !m.mine && m.seq > now.readIn && m.seq <= to).length;
        now.readIn = to;
        now.row = { ...now.row, unread: to >= (now.row.last?.seq ?? 0) ? 0 : Math.max(0, now.row.unread - seen) };
      }
      now.row = { ...now.row, marked: false };
      bump(now);
      o.changed();
      return now.row.unread;
    },
    /** A message he sent from here; Telegram does not tell this connection about it. */
    sent(m: Message, c: ChatsClient): Promise<ChatMessage> {
      const chat = chatFor(String(m.chat.id));
      put(m);
      return read([m], chat, c, pages.get(chat.row.id)?.messages).then(([message]) => message!);
    },
    has: (id: string, seq: number): boolean => pages.get(id)?.messages.some((m) => m.seq === seq) ?? false,
    /** Where the photo of a message is; read again when it is not known or `fresh` is asked for. Null: no photo there. */
    async photoAt(id: string, seq: number, client: ChatsClient, fresh: boolean): Promise<FileDownloadLocation | null> {
      const key = `${id}/${seq}`;
      const known = places.get(key);
      if (known && !fresh) return known;
      const c = chatFor(id);
      const [m] = await client.messages(c.ctx.chat, [seq]);
      return m ? mapped(m, c.ctx).photoAt : null;
    },
    clear(): void {
      chats = null;
      pages.clear();
      places.clear();
      dropAsked();
    },
  };
}
export type Feed = ReturnType<typeof createFeed>;
