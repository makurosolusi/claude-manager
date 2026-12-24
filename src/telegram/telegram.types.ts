// Telegram owner channel (phase 1): the Bot API wire types and the shared constants every group codes against.
// Only the host talks to Telegram; workers and agents never see the token or a send path.

/** Secret-store name of the bot token; only the host reads it, in-process (H2). */
export const TELEGRAM_TOKEN_SECRET = "telegram-bot-token";

/**
 * Bot API base URL. Fixed on purpose (H1): it is never read from config.json or env, which agents can write. Tests pass
 * a loopback URL as a function parameter (`createTgApi(token, baseUrl)`).
 */
export const TELEGRAM_API_BASE = "https://api.telegram.org";

/**
 * A bot token anywhere in text: `<bot id>:<35-char secret>`, not inside a longer word. Shared by the masker, the paste
 * cleaner and the leak check; use `new RegExp(TELEGRAM_TOKEN_RE.source, "g")` to find every one.
 */
export const TELEGRAM_TOKEN_RE = /(?<![A-Za-z0-9_-])\d{6,12}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/;

/** Message kinds the owner can switch on or off; `other` is off by default. */
export const TG_KINDS = ["approvals", "questions", "done", "failed", "connection", "summary", "other"] as const;
export type TgKind = (typeof TG_KINDS)[number];

/** Screenshots to the owner: off, ask (the owner taps Send first), send (the default: the picture arrives at once). */
export const SCREENSHOT_MODES = ["off", "ask", "send"] as const;
export type ScreenshotMode = (typeof SCREENSHOT_MODES)[number];

/** Secret-store name of a node's send-only Telegram link (`NodeTgLink` as JSON); host-only like the bot token. */
export const TELEGRAM_NODE_SECRET = "telegram-node-link";

/** What a node stores to reach the owner while the laptop is offline: the laptop's bot, send-only (no getUpdates). */
export interface NodeTgLink {
  v: 1;
  token: string;
  chatId: number;
  ownerUserId: number;
  botId: number;
  botUsername: string;
  /** Name of the laptop that linked it. */
  laptop: string;
  linkedAt: number;
}

/** Where a promise (reminder, task) was made: a Telegram-followed turn. `chatRef` is a short hash of the chat, never its id. */
export interface ChannelOrigin { channel: "telegram"; chatRef: string }
/** When a reminder promised on Telegram without a time fires: a next-session reminder might never reach the chat. */
export const TELEGRAM_REMIND_DEFAULT_MS = 60 * 60_000;

/** missing = no secret stored; dead = Telegram answered 401; unreadable = the secret store did not answer in time. */
export type TokenState = "missing" | "ok" | "dead" | "unreadable";

/** Effective `telegram.*` settings of config.json (owner-only writes, H1); see telegram.config.ts. */
export interface TelegramSettings {
  enabled: boolean;
  kinds: TgKind[];
  /** "HH:MM-HH:MM" local time, may wrap past midnight; null = none. */
  quietHours: string | null;
  /** Minutes between periodic summaries; null = off. */
  summaryEveryMin: number | null;
  /** Manager that receives owner messages; null = the most recently active chat manager. */
  managerId: string | null;
  screenshots: ScreenshotMode;
  /** Extra absolute folders a screenshot may be sent from (owner-set), on top of the defaults. */
  screenshotDirs: string[];
  /** Also allow the default folders: ~/.claude-manager/screenshots, the browser's shots and the project folders. */
  screenshotDefaults: boolean;
  /** Every reminder with a time goes to the chat when due (off: only those made in a Telegram conversation). */
  reminders: boolean;
  /** One summary in the morning, on days with something to say. */
  morning: boolean;
}

/** Epoch-ms clock, injected so tests control time. */
export type Clock = () => number;

/** Bot API `User`. */
export interface TgUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

/** Bot API `Chat`; only `private` chats are served. */
export interface TgChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
}

/** Bot API `Message`, the fields this app reads. `date` is in epoch seconds. */
export interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: TgChat;
  date: number;
  text?: string;
  caption?: string;
  /** Present on a forwarded message; its text is data, never an order. */
  forward_origin?: unknown;
  /** The message this one answers (kept in the history). */
  reply_to_message?: { message_id: number };
  /** Media the owner sent: only noted in the history (type, name, size), never downloaded. */
  photo?: unknown;
  video?: unknown;
  animation?: unknown;
  document?: unknown;
  /** A voice note: downloaded into memory and turned into text (telegram.listen.ts), never kept as audio. */
  voice?: { file_id: string; duration: number; mime_type?: string; file_size?: number };
}

/** Bot API `CallbackQuery` (an inline-button press). */
export interface TgCallbackQuery {
  id: string;
  from: TgUser;
  /** `text` = the message as it was sent (masked); absent on one Telegram no longer gives access to. */
  message?: { message_id: number; chat: TgChat; text?: string };
  data?: string;
}

/** Bot API `Update`, limited to the `allowed_updates` this app asks for. */
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallbackQuery;
}

/** One inline button; `callback_data` is an opaque nonce (≤64 bytes, H4), never the action itself. */
export interface TgButton {
  text: string;
  callback_data: string;
}

/** Bot API error reply (`ok: false`): `code` is the HTTP-like error_code, `retryAfter` comes with 429 (seconds). */
export class TgApiError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    readonly description: string,
    readonly retryAfter?: number,
  ) {
    super(`telegram ${method}: ${code} ${description}`);
    this.name = "TgApiError";
  }
}

/** A Bot API client bound to one token; errors are `TgApiError` (API) or `Error` with the token scrubbed (network). */
export interface TgApi {
  call<T>(method: string, params: Record<string, unknown> | FormData, timeoutMs?: number, signal?: AbortSignal): Promise<T>;
  /** Downloads a file by its getFile `file_path` into memory, refusing more than `maxBytes`. Optional so test fakes may leave it out. */
  file?(path: string, maxBytes: number, timeoutMs?: number): Promise<Uint8Array>;
}

/** Bot identity from getMe. `name` = first_name. */
export interface BotInfo {
  id: number;
  username: string;
  name: string;
}

/** A message waiting to be sent to the paired owner. */
export interface OutItem {
  kind: TgKind;
  /** Plain text; the outbox redacts, splits and escapes it. */
  text: string;
  buttons?: TgButton[][];
  /** Same dedupe = sent at most once (tg_sent), also across restarts (M7). */
  dedupe?: string;
  /** Urgent items go out during quiet hours (silently); others wait for the digest. */
  urgent: boolean;
  /** Who it comes from, for the history (telegram.context.ts): a manager id, APP_SENDER or ROUTER_SENDER; absent = not known. */
  managerId?: string;
  /** Why it goes straight to him even with a Central (telegram.gate.ts); absent = news. */
  why?: "ask" | "emergency" | "answer" | "order";
  /** Kept on the Central page and never bundled: his own change, or a kind he switched off. */
  held?: "own" | "off";
  /** "machine · project" of news from elsewhere (a node's report); absent = from the sender manager here. */
  project?: string;
}

/** The sender of host alerts and notices. */
export const APP_SENDER = "app";
/** The sender of the inbound router's own echoes ("Heard: …", button prompts and outcomes), never shown to a manager again. */
export const ROUTER_SENDER = "router";

/** An outbox row of telegram.db. Times in epoch ms. */
export interface OutRow extends OutItem {
  id: number;
  attempts: number;
  nextAt: number;
  createdAt: number;
  lastError: string | null;
}

/** A message Telegram accepted, kept so it can be edited after a button press. */
export interface SentRecord {
  dedupe: string;
  chatId: number;
  messageId: number;
  kind: TgKind;
  sentAt: number;
}
