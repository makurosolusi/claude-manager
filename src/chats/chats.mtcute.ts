import type { Dialog, FileDownloadLocation, Message, User } from "@mtcute/core";
import type { ChatsApp } from "./chats.vault.ts";
import type { ChatsError } from "./chats.types.ts";

// The one place that talks to the Telegram library. Everything else uses the narrow `ChatsClient`, so the tests put a fake in its
// place. The library is loaded on first use only: a dashboard where nobody links Telegram never pays for it.

/** What Telegram tells us while connected. Peers are marked ids. */
export interface ChatsEvents {
  message(m: Message): void;
  edited(m: Message): void;
  /** `chat` null: a person or a small group, whose message ids are unique over all of those. */
  deleted(ids: number[], chat: number | null): void;
  /** `unread`: what is left, only when he read (not `out`). */
  read(e: { chat: number; out: boolean; upTo: number; unread: number }): void;
  /** The line to Telegram went away or is back; the library reconnects by itself. */
  line(up: boolean): void;
  error(err: unknown): void;
}

export interface SignInSteps {
  signal: AbortSignal;
  onUrl(url: string, until: number): void;
  onScanned(): void;
  /** Asked again after `onWrong`. Must reject when the signal aborts: the library waits for it. */
  password(): Promise<string>;
  onWrong(): void;
}

/** What the account does with a chat that has no setting of its own. */
export interface MutedByDefault { people: boolean; groups: boolean }

/**
 * Calls wait inside the library while there is no network and never fail for it: every caller sets its own time limit.
 */
export interface ChatsClient {
  listen(e: ChatsEvents): void;
  signIn(steps: SignInSteps): Promise<void>;
  /** Connects with a saved session and starts the live updates. */
  start(session: string): Promise<void>;
  exportSession(): Promise<string>;
  passwordHint(): Promise<string | null>;
  me(): Promise<User>;
  mutedByDefault(): Promise<MutedByDefault>;
  dialogs(limit: number): AsyncIterable<Dialog>;
  dialogsOf(ids: number[]): Promise<(Dialog | null)[]>;
  /** Newest first. */
  history(chat: number, o: { before?: number; limit: number }): Promise<Message[]>;
  messages(chat: number, ids: number[]): Promise<(Message | null)[]>;
  send(chat: number, text: string, o: { re?: number; randomId: bigint }): Promise<Message>;
  read(chat: number, upTo: number, o: { unmark: boolean }): Promise<void>;
  picture(at: FileDownloadLocation): Promise<Uint8Array>;
  logOut(): Promise<void>;
  destroy(): Promise<void>;
}
export type MakeClient = (app: ChatsApp) => Promise<ChatsClient>;

// ---------------------------------------------------------------- what went wrong

/** A refusal the page gets as it is: the sentence never holds a name, a text or an id. */
export class ChatsFail extends Error {
  constructor(readonly code: ChatsError["code"], message: string, readonly until?: number) {
    super(message);
  }
}

export type Trouble =
  | { kind: "ended" | "app" | "no-write" | "no-chat" | "no-message" | "duplicate" | "stale-file" | "offline" | "failed" }
  /** `everywhere`: no call at all until then; else only this chat (slow mode). */
  | { kind: "wait"; ms: number; everywhere: boolean };

/** Ours, for a call that got no answer in time: the library itself never says so. */
export class NoAnswer extends Error {}

const KINDS: [Exclude<Trouble["kind"], "wait">, RegExp][] = [
  ["ended", /^(AUTH_KEY_(UNREGISTERED|INVALID|DUPLICATED)|SESSION_(REVOKED|EXPIRED)|USER_DEACTIVATED(_BAN)?)$/],
  ["app", /^API_ID_(INVALID|PUBLISHED_FLOOD)$/],
  ["duplicate", /^RANDOM_ID_DUPLICATE$/],
  ["stale-file", /^(FILE_REFERENCE_|FILE_ID_INVALID|LOCATION_INVALID)/],
  ["no-message", /^(REPLY_MESSAGE_ID_INVALID|REPLY_TO_INVALID|MESSAGE_ID_INVALID|MSG_ID_INVALID)$/],
  ["no-write", /^(CHAT_(WRITE_FORBIDDEN|ADMIN_REQUIRED|RESTRICTED|SEND_\w+_FORBIDDEN|GUEST_SEND_FORBIDDEN)|USER_BANNED_IN_CHANNEL|USER_IS_BLOCKED|YOU_BLOCKED_USER|PRIVACY_PREMIUM_REQUIRED|ALLOW_PAYMENT_REQUIRED\w*|INPUT_USER_DEACTIVATED|USER_IS_BOT|PEER_FLOOD|TOPIC_CLOSED)$/],
  ["no-chat", /^(PEER_ID_INVALID|CHAT_ID_INVALID|CHANNEL_(PRIVATE|INVALID)|CHAT_FORBIDDEN|USER_ID_INVALID)$/],
];

/** Read from the shape, not the class: that would load the library. */
export function troubleOf(err: unknown): Trouble {
  if (err instanceof NoAnswer) return { kind: "offline" };
  const { text, seconds } = (err ?? {}) as { text?: unknown; seconds?: unknown };
  // The library's own error for a chat it never met; by its words, as class names are shortened in the built program.
  if (err instanceof Error && /^Peer .*(not found|no access hash)/.test(err.message)) return { kind: "no-chat" };
  if (typeof text !== "string") return { kind: "failed" };
  const wait = /^([A-Z_]+)_WAIT_(\d+|%d)$/.exec(text);
  if (wait) return { kind: "wait", ms: (typeof seconds === "number" ? seconds : Number(wait[2]) || 1) * 1000, everywhere: wait[1] !== "SLOWMODE" };
  return { kind: KINDS.find(([, re]) => re.test(text))?.[0] ?? "failed" };
}

/** For the log: Telegram's own error code or the kind of error, never its message, which can hold a name or an id. */
export function kindOf(err: unknown): string {
  const text = (err as { text?: unknown } | null)?.text;
  if (typeof text === "string" && /^[A-Z0-9_%d]+$/.test(text)) return text;
  return err instanceof Error ? err.constructor.name : typeof err;
}
export const logKind = (what: string, err: unknown): void => console.error(`own chats: ${what}: ${kindOf(err)}`);

/** `p`, or a `NoAnswer` after `ms`. A late failure of `p` is swallowed by the race. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new NoAnswer("no answer from Telegram in time")), ms); });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- the real one

/** The library's lowest log level. */
const LOGS_OFF = 0;

let guarded = false;
/**
 * A rejection the library leaves unhandled inside itself: Bun would write its whole message to the log, and other
 * versions or settings end the process. From the first client on it is a line with only its kind; another module's can't be told
 * apart and gets the same.
 */
export function guardProcess(): void {
  if (guarded) return;
  guarded = true;
  process.on("unhandledRejection", (err) => logKind("left unhandled", err));
}

/** Memory storage and no library logs: nothing about the account reaches the disk or a log. */
export const makeMtcute: MakeClient = async (app) => {
  const { Long, MemoryStorage, TelegramClient } = await import("@mtcute/bun");
  guardProcess();
  const tg = new TelegramClient({
    apiId: app.id, apiHash: app.hash, storage: new MemoryStorage(), logLevel: LOGS_OFF,
    initConnectionOptions: { deviceModel: "claude-manager" },
  });
  return {
    listen(e) {
      tg.onNewMessage.add((m) => e.message(m));
      tg.onEditMessage.add((m) => e.edited(m));
      tg.onDeleteMessage.add((u) => e.deleted(u.messageIds, u.channelId));
      tg.onHistoryRead.add((u) => {
        if (!u.isDiscussion && !u.isMonoForum && !u.threadId) e.read({ chat: u.chatId, out: u.isOutbox, upTo: u.maxReadId, unread: u.unreadCount });
      });
      tg.onConnectionState.add((s) => e.line(s === "connected" || s === "updating"));
      tg.onError.add((err) => e.error(err));
    },
    async signIn(s) {
      await tg.signInQr({
        abortSignal: s.signal, password: () => s.password(), invalidPasswordCallback: () => s.onWrong(), onQrScanned: () => s.onScanned(),
        onUrlUpdated: (url, expires) => s.onUrl(url, expires.getTime()),
      });
    },
    async start(session) {
      await tg.importSession(session, true);
      await tg.connect();
      await tg.startUpdatesLoop();
    },
    exportSession: () => tg.exportSession(),
    passwordHint: () => tg.getPasswordHint(),
    me: () => tg.getMe(),
    async mutedByDefault() {
      const muted = async (what: "inputNotifyUsers" | "inputNotifyChats"): Promise<boolean> => {
        const s = await tg.call({ _: "account.getNotifySettings", peer: { _: what } });
        return s.muteUntil === undefined ? s.silent === true : s.muteUntil > Date.now() / 1000;
      };
      const [people, groups] = await Promise.all([muted("inputNotifyUsers"), muted("inputNotifyChats")]);
      return { people, groups };
    },
    dialogs: (limit) => tg.iterDialogs({ limit }),
    dialogsOf: (ids) => tg.getPeerDialogs(ids),
    history: (chat, { before, limit }) => tg.getHistory(chat, { limit, ...(before === undefined ? {} : { offset: { id: before, date: 0 } }) }),
    messages: (chat, ids) => tg.getMessages(chat, ids),
    send: (chat, text, { re, randomId }) => tg.sendText(chat, text, { replyTo: re, randomId: Long.fromString(String(randomId)) }),
    async read(chat, upTo, { unmark }) {
      await tg.readHistory(chat, { maxId: upTo });
      // Reading does not take away a mark he set by hand, and the library can only set one.
      if (unmark) await tg.call({ _: "messages.markDialogUnread", unread: false, peer: { _: "inputDialogPeer", peer: await tg.resolvePeer(chat) } });
    },
    picture: (at) => tg.downloadAsBuffer(at),
    async logOut() {
      await tg.logOut();
    },
    destroy: () => tg.destroy(),
  };
};
