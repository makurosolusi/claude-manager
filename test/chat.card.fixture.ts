import { Dialog, Long, Message, PeersIndex, User } from "@mtcute/core";
import { createLink, type ChatsLink, type Times } from "../src/chats/chats.link.ts";
import type { ChatsClient, ChatsEvents, MakeClient } from "../src/chats/chats.mtcute.ts";
import type { ChatsState } from "../src/chats/chats.types.ts";
import type { ChatsApp, ChatsVault } from "../src/chats/chats.vault.ts";

// A Telegram that lives in this file: real library objects made from raw answers, behind the narrow client. It answers late, loses
// answers, asks to wait, and ends sessions, as the real one does. Nothing here reaches a network.

export const [ME, ANA, BOT, GONE] = [111, 222, 333, 999];
export const GROUP = -444;
export const SUPER = -1_000_000_000_123;
export const APP: ChatsApp = { id: 12345, hash: "0123456789abcdef0123456789abcdef" };
export const SESSION = "fake-session";
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
/** Seconds, as Telegram writes them. */
const T0 = 1_800_000_000;

type Raw = Record<string, unknown>;
export const long = (n: number) => Long.fromNumber(n);
export const user = (id: number, firstName: string | undefined, over: Raw = {}): Raw => ({ _: "user", id, accessHash: long(id), firstName, phone: "628120000000", ...over });
export const smallGroup = (id: number, title: string, over: Raw = {}): Raw => ({ _: "chat", id: -id, title, participantsCount: 3, date: T0, version: 1, photo: { _: "chatPhotoEmpty" }, ...over });
export const bigGroup = (id: number, title: string, over: Raw = {}): Raw => ({ _: "channel", id: -id - 1_000_000_000_000, accessHash: long(5), title, date: T0, photo: { _: "chatPhotoEmpty" }, megagroup: true, ...over });
const peerOf = (id: number): Raw => (id > 0 ? { _: "peerUser", userId: id } : id < -1e12 ? { _: "peerChannel", channelId: -id - 1e12 } : { _: "peerChat", chatId: -id });
/** `from`: the writer in a group; ME makes it his own. */
export const msg = (chat: number, id: number, message: string, from = chat, over: Raw = {}): Raw => ({
  _: "message", id, peerId: peerOf(chat), date: T0 + id, message, ...(from === ME ? { out: true } : {}), ...(chat < 0 || from !== chat ? { fromId: peerOf(from) } : {}), ...over,
});
export const answers = (id: number): Raw => ({ replyTo: { _: "messageReplyHeader", replyToMsgId: id } });
export const service = (chat: number, id: number, from: number, action: Raw): Raw => ({ ...msg(chat, id, "", from), _: "messageService", action });
export const photo = (id: number, over: Raw = {}): Raw => ({
  media: { _: "messageMediaPhoto", photo: { _: "photo", id: long(id), accessHash: long(1), fileReference: new Uint8Array([1]), date: T0, dcId: 2, sizes: [{ _: "photoSize", type: "m", w: 320, h: 240, size: 9_000 }, { _: "photoSize", type: "x", w: 1280, h: 960, size: 90_000 }, { _: "photoSize", type: "w", w: 2560, h: 1920, size: 900_000 }] }, ...over },
});
export const thumb = (type: string, w: number, h: number): Raw => ({ _: "photoSize", type, w, h, size: w * h });
export const STICKER: Raw = { _: "documentAttributeSticker", alt: "😂", stickerset: { _: "inputStickerSetEmpty" } };
/** A sticker, video or GIF, by its attributes. `over`: of the message's media. */
export const doc = (id: number, mimeType: string, attributes: Raw[], thumbs: Raw[] = [], over: Raw = {}, size = 40_000): Raw => ({
  media: { _: "messageMediaDocument", document: { _: "document", id: long(id), accessHash: long(1), fileReference: new Uint8Array([1]), date: T0, dcId: 2, mimeType, size, attributes, thumbs }, ...over },
});
export const peersOf = (raw: Raw[]): PeersIndex => PeersIndex.from({ users: raw.filter((p) => p._ === "user"), chats: raw.filter((p) => p._ !== "user") } as never);

/** The error the library throws for one of Telegram's codes. */
export const rpc = (text: string, seconds?: number): Error => Object.assign(new Error(`${text}: told by Telegram`), { text, seconds });
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function until<T>(what: () => T | Promise<T>, ms = 2_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const got = await what();
    if (got) return got as NonNullable<T>;
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await sleep(3);
  }
}

interface Kept { id: number; messages: Raw[]; dialog: Raw }

export class FakeTelegram {
  peers: Raw[] = [user(ME, "Budi", { self: true }), user(ANA, "Ana"), user(BOT, "Helper", { bot: true }), smallGroup(GROUP, "Family")];
  chats: Kept[] = [];
  /** Every request, by name. */
  calls: string[] = [];
  /** The numbers each dialogsOf asked for, and the random id of each send. */
  askedFor: number[][] = [];
  randomIds: bigint[] = [];
  made = 0;
  destroyed = 0;
  signedOut = 0;
  /** Sessions this account knows. */
  readonly sessions = new Set<string>([SESSION]);
  /** Answers of the next calls by name: an error is thrown; "lost": it is done, the answer never comes. */
  readonly next: Record<string, (Error | "lost")[]> = {};
  /** Nothing gets through: calls wait, as in the library. */
  down = false;
  delay = 1;
  /** Set: two-step verification. */
  password: string | null = null;
  /** The account's own setting for chats without one. */
  quiet = { people: false, groups: false };
  qrMs = 40;
  private scanned: (() => void) | null = null;
  private readonly random = new Map<string, Raw>();
  private events: ChatsEvents | null = null;
  pictures = 0;
  /** Where each picture was asked for. */
  pictured: unknown[] = [];
  mostPictures = 0;

  chat(id: number, messages: Raw[], dialog: Raw = {}): this {
    this.chats.push({ id, messages, dialog });
    return this;
  }
  kept = (id: number): Kept => this.chats.find((c) => c.id === id)!;
  message = (raw: Raw): Message => new Message(raw as never, peersOf(this.peers));
  dialog = (c: Kept): Dialog => {
    const last = c.messages.at(-1);
    return new Dialog(
      { _: "dialog", peer: peerOf(c.id), topMessage: last?.id ?? 0, readInboxMaxId: last?.id ?? 0, readOutboxMaxId: 0, unreadCount: 0, unreadMentionsCount: 0, unreadReactionsCount: 0, unreadPollVotesCount: 0, notifySettings: { _: "peerNotifySettings" }, ...c.dialog } as never,
      peersOf(this.peers), new Map(last ? [[c.id, last as never]] : []),
    );
  };

  // What happens on his phone, or at the others.
  arrives(raw: Raw, chat: number): void {
    const c = this.kept(chat);
    c.messages.push(raw);
    if (!raw.out) c.dialog.unreadCount = Number(c.dialog.unreadCount ?? 0) + 1;
    this.events?.message(this.message(raw));
  }
  edits(chat: number, id: number, over: Raw): void {
    const at = this.kept(chat).messages.findIndex((m) => m.id === id);
    this.kept(chat).messages[at] = { ...this.kept(chat).messages[at], ...over };
    this.events?.edited(this.message(this.kept(chat).messages[at]!));
  }
  deletes(chat: number, ids: number[]): void {
    const c = this.kept(chat);
    c.messages = c.messages.filter((m) => !ids.includes(m.id as number));
    this.events?.deleted(ids, chat < -1e12 ? chat : null);
  }
  reads(chat: number, upTo: number, unread: number, out = false): void {
    if (!out) Object.assign(this.kept(chat).dialog, { readInboxMaxId: upTo, unreadCount: unread });
    this.events?.read({ chat, out, upTo, unread });
  }
  line(up: boolean): void { this.events?.line(up); }
  fails(err: Error): void { this.events?.error(err); }
  scan(): void { this.scanned?.(); }

  private async does<T>(name: string, fn: () => T): Promise<T> {
    this.calls.push(name);
    await sleep(this.delay);
    while (this.down) await sleep(5);
    const next = this.next[name]?.shift();
    if (next instanceof Error) throw next;
    const got = fn();
    return next === "lost" ? new Promise<T>(() => undefined) : got;
  }
  count = (name: string): number => this.calls.filter((c) => c === name).length;

  readonly make: MakeClient = async () => {
    this.made++;
    let closed = false;
    let session = "";
    const does = <T>(name: string, fn: () => T): Promise<T> => {
      if (closed) return Promise.reject(new Error("the client is destroyed"));
      return this.does(name, fn);
    };
    const client: ChatsClient = {
      listen: (e) => { this.events = e; },
      signIn: (s) => new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        s.signal.addEventListener("abort", () => { clearTimeout(timer); reject(s.signal.reason); }, { once: true });
        const url = async (n: number): Promise<void> => {
          await does("qr", () => undefined);
          if (s.signal.aborted) return;
          s.onUrl(`tg://login?token=fake${n}`, Date.now() + this.qrMs);
          timer = setTimeout(() => void url(n + 1).catch(reject), this.qrMs * 0.8);
        };
        this.scanned = () => {
          clearTimeout(timer);
          s.onScanned();
          (async () => {
            while (this.password !== null) {
              if ((await does("password", await s.password().then((p) => () => p))) === this.password) break;
              s.onWrong();
            }
            await does("login", () => undefined);
            session = SESSION;
            this.sessions.add(session);
          })().then(resolve, reject);
        };
        url(1).catch(reject);
      }),
      start: (given) => does("start", () => {
        if (!this.sessions.has(given)) throw rpc("AUTH_KEY_UNREGISTERED");
        session = given;
      }),
      exportSession: () => does("export", () => session),
      passwordHint: () => does("hint", () => "the cat"),
      me: () => does("me", () => new User(this.peers.find((p) => p.id === ME) as never)),
      mutedByDefault: () => does("muted", () => this.quiet),
      dialogs: (limit) => {
        const all = () => does("dialogs", () => this.chats.slice(0, limit).map(this.dialog));
        return (async function* () { yield* await all(); })();
      },
      dialogsOf: (ids) => (this.askedFor.push(ids), does("dialogsOf", () => ids.map((id) => { const c = this.kept(id); return c ? this.dialog(c) : null; }))),
      history: (chat, { before = Infinity, limit }) => does("history", () => this.kept(chat).messages.filter((m) => (m.id as number) < before).slice(-limit).reverse().map(this.message)),
      messages: (chat, ids) => does("messages", () => ids.map((id) => { const m = this.kept(chat).messages.find((x) => x.id === id); return m ? this.message(m) : null; })),
      send: (chat, text, { re, randomId }) => (this.randomIds.push(randomId), does("send", () => {
        if (this.random.has(String(randomId))) throw rpc("RANDOM_ID_DUPLICATE");
        const c = this.kept(chat);
        const raw = msg(chat, Number(c.messages.at(-1)?.id ?? 0) + 1, text, ME, re ? answers(re) : {});
        this.random.set(String(randomId), raw);
        c.messages.push(raw);
        return this.message(raw);
      })),
      read: (chat, upTo) => does("read", () => { this.kept(chat).dialog.readInboxMaxId = upTo; }),
      picture: async (at) => {
        this.pictured.push(at);
        this.mostPictures = Math.max(this.mostPictures, ++this.pictures);
        return does("picture", () => PNG).finally(() => this.pictures--);
      },
      logOut: () => does("logOut", () => { this.signedOut++; this.sessions.delete(session); }),
      destroy: async () => { if (!closed) this.destroyed++; closed = true; },
    };
    return client;
  };
}

/** The secret store. `broken`: which of its calls fail. */
export class FakeVault implements ChatsVault {
  broken = new Set<"read" | "save" | "remove">();
  constructor(public app: ChatsApp | null = null, public session: string | null = null) {}
  private check(what: "read" | "save" | "remove"): void { if (this.broken.has(what)) throw new Error("locked"); }
  async read() { this.check("read"); return { app: this.app, session: this.session }; }
  async saveApp(app: ChatsApp) { this.check("save"); this.app = app; }
  async saveSession(session: string) { this.check("save"); this.session = session; }
  async removeApp() { this.check("remove"); this.app = null; }
  async removeSession() { this.check("remove"); this.session = null; }
}

export const FAST: Times = { idleMs: 5_000, signIdleMs: 5_000, answerMs: 150, graceMs: 30, retryMs: [15, 60], refreshMs: 60_000 };
const open: ChatsLink[] = [];
export function linkWith(tg: FakeTelegram, vault: FakeVault, times: Partial<Times> = {}, changed: () => void = () => undefined): ChatsLink {
  const link = createLink({ client: tg.make, vault, changed, times: { ...FAST, ...times } });
  open.push(link);
  return link;
}
/** After each test: no timer of one runs into the next. */
export const closeLinks = (): void => { for (const l of open.splice(0)) l.close(); };

export type Step<S extends ChatsState["step"]> = Extract<ChatsState, { step: S }>;
/** Looks, as the page does, until this step is there. */
export const reach = <S extends ChatsState["step"]>(link: ChatsLink, step: S, also: (s: Step<S>) => boolean = () => true): Promise<Step<S>> =>
  until(async () => { const s = await link.look(); return s.step === step && also(s as Step<S>) ? (s as Step<S>) : null; });
export const key = (n: number): string => n.toString(16).padStart(32, "a");
