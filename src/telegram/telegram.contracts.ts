import type { Database } from "bun:sqlite";
import type { HostHandlers } from "../host/host.socket.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import type { BotInfo, Clock, OutItem, OutRow, SentRecord, TelegramSettings, TgApi, TgCallbackQuery, TgChat, TgMessage, TgUpdate, TgUser, TokenState } from "./telegram.types.ts";

// Service contracts between the groups (M12). Group A implements the transport (outbox, poller), Group B the state and
// security (store, pairing, callbacks, token), Group C wires them in telegram.host.ts. Change a contract only with the manager.

/** Keys of the `tg_state` table. `offset` is owned by `TelegramStore.offset`; the rest are plain strings. */
export type TgStateKey =
  | "ownerUserId" | "chatId" | "ownerName" | "ownerUsername" | "pairedAt"
  | "botId" | "botUsername" | "botName" | "offset" | "afk" | "tokenState" | "lastPollAt" | "testAt"
  /** JSON `{ [node]: { at: number; fp: "<botId>:<chatId>" } }`: the remotes given the send-only link. */
  | "nodeLinks"
  /** "on" or "off": whether a chat may close idle apps, absent = on; written by the dashboard-only verb, kept across unpair and pairing. */
  | "closeApps"
  /** JSON `{ sent: { "<chatRef>:<hash>": at }, last: { [managerId]: at } }`: the follow-up gate (telegram.followup.gate.ts). */
  | "followUps"
  /** JSON `{ [key]: PendingRecord }`: owner messages still waiting for their answer (telegram.pending.ts). */
  | "pendingReplies"
  /** JSON `{ last: { "<hash>": at }, recent: [at] }`: the texts to the owner of the last 10 minutes and hour (telegram.send.ts). */
  | "textSends";

/** telegram.db access (Group B, telegram.store.ts). All times epoch ms. */
export interface TelegramStore {
  get(key: TgStateKey): string | null;
  /** null deletes the key. */
  set(key: TgStateKey, value: string | null): void;
  /** Next getUpdates offset (last update_id + 1); 0 = none yet. Saved before an update is handled (M5). */
  offset(): number;
  setOffset(next: number): void;
  /** Queues an item; null when its dedupe is already queued or sent. */
  enqueue(item: OutItem, now: number): number | null;
  /** Items due at `now`, oldest first. */
  due(now: number, limit: number): OutRow[];
  /** Counts a failed attempt and schedules the next one. */
  retry(id: number, nextAt: number, error: string): void;
  /** Removes the row; `sent` (Telegram accepted it) is recorded in tg_sent when the item has a dedupe. */
  finish(id: number, sent: { chatId: number; messageId: number } | null, now: number): void;
  sent(dedupe: string): SentRecord | null;
  /** Queued rows. */
  size(): number;
  /** Drops tg_sent rows older than 7 days and expired callback nonces (`apps.*` ones are kept 7 days, so a late tap can be audited). */
  prune(now: number): void;
  close(): void;
}

/** A one-time pairing code with its deep link `https://t.me/<bot>?start=<code>`. */
export interface PairOffer {
  code: string;
  link: string;
  expiresAt: number;
}

/** A Telegram user who sent the right code; bound only after the owner confirms in the dashboard (H3). */
export interface PairCandidate {
  userId: number;
  chatId: number;
  name: string;
  username: string | null;
  at: number;
}

/** The paired owner. */
export interface PairedOwner {
  userId: number;
  chatId: number;
  name: string;
  username: string | null;
  pairedAt: number;
}

/** Pairing (Group B, telegram.pairing.ts): codes are single use, valid 15 min; 5 wrong tries silence a sender until expiry. */
export interface TelegramPairing {
  /** Replaces any open offer with a new code. */
  open(botUsername: string): PairOffer;
  /** The open, unexpired offer. */
  offer(): PairOffer | null;
  /** A private-chat `/start <code>` or `/pair <code>` from a non-owner; returns the candidate on a match, else null (no reply is sent). */
  claim(msg: TgMessage): PairCandidate | null;
  candidate(): PairCandidate | null;
  /** The owner's dashboard confirmation binds the candidate; throws when there is none. */
  confirm(): PairedOwner;
  owner(): PairedOwner | null;
  /** Clears the owner; returns who was paired, so they can be told (H3). */
  unpair(): PairedOwner | null;
  /** True only for the paired owner in their private chat. */
  isOwner(from: TgUser | undefined, chat: TgChat): boolean;
}

/** What an inline button does; the action is looked up server-side by nonce, never read from callback data (H4). */
export type CallbackAction =
  | "approval.allow" | "approval.deny" | "policy.approve" | "policy.deny"
  | "order.confirm" | "order.cancel" | "stop.confirm" | "stop.cancel" | "photo.send" | "photo.discard"
  | "profile.approve" | "profile.reject" | "question.answer" | "question.all"
  | "apps.close" | "apps.quit" | "apps.keep" // target = the app's identity as JSON; issued by telegram.apps.ts only
  | "voice.listen"; // target = the cleaned, masked text to read aloud (telegram.voice.send.ts)

/** A redeemed button press. `target` = the approval, request or order id the action applies to (questions: telegram.questions.ts). */
export interface CallbackGrant {
  nonce: string;
  action: CallbackAction;
  target: string;
  chatId: number;
  messageId: number;
}

/** Button nonces (Group B, telegram.callbacks.ts), stored in tg_callbacks. */
export interface TelegramCallbacks {
  /** A fresh random nonce (≤64 bytes) for one button. */
  issue(action: CallbackAction, target: string, ttlMs: number): string;
  /** Ties issued nonces to the message that carries them, once Telegram returns its id. */
  bind(nonces: string[], chatId: number, messageId: number): void;
  /** What a button was issued for, spent and expired ones too; for the audit of a refused press, never to act on. */
  stored?(nonce: string): { action: string; target: string } | null;
  /** Checks owner, chat, message, expiry and single use, then marks it used; null on any mismatch (forgery, replay). */
  redeem(q: TgCallbackQuery, ownerUserId: number): CallbackGrant | null;
  /** `redeem`'s checks without spending the button. */
  peek(q: TgCallbackQuery, ownerUserId: number): CallbackGrant | null;
}

/** The bot token (Group B, telegram.token.ts). The value never leaves the host process. */
export interface TelegramToken {
  state(): TokenState;
  /** The stored token, or null when missing or unreadable. */
  read(): Promise<string | null>;
  /** Cleans a paste, validates it with getMe, stores it; a different bot resets pairing and the offset. */
  set(raw: string): Promise<BotInfo>;
  remove(): Promise<boolean>;
  /** Telegram answered 401: the token is revoked. */
  markDead(): void;
}

/** Dependencies of the outbox (Group A, telegram.outbox.ts). */
export interface OutboxDeps {
  store: TelegramStore;
  /** null while there is no usable token. */
  api: () => TgApi | null;
  /** The paired owner's chat; null = not paired, nothing is sent. */
  chatId: () => number | null;
  /** Masks secrets (vault values, maskText, token patterns) before anything leaves (M9). */
  redact: (text: string) => string;
  now: Clock;
  /** Whether the item with this dedupe key says nothing true any more (a question settled while it waited): it is dropped, not sent. */
  stale?: (dedupe: string) => Promise<boolean>;
  /** Called with the message ids Telegram returned (one per part), e.g. to bind callback nonces. */
  onSent?: (item: OutItem, messageIds: number[]) => void;
  /** An item given up after OUTBOX_MAX_ATTEMPTS (kept in the history as not sent). */
  onDropped?: (row: OutRow) => void;
  /** An item finished unsent because `stale` said it is settled. */
  onSettled?: (row: OutRow) => void;
}

/** An item as `push` takes it: `newsKey` is stored as the dedupe key of an item without one, so its news row can be found again. */
export type QueuedItem = OutItem & { newsKey?: string };

/** A file the bot sent the owner (telegram.photo.ts), as the history records it; `data` is copied for the allowed types only. */
export interface SentMedia {
  messageId: number;
  as: "photo" | "document" | "video" | "animation";
  name: string;
  bytes: number;
  mime: string;
  data: Uint8Array;
  caption: string;
}

/** Sends queued items 1/s to the owner, honouring 429 retry_after and retrying other failures with backoff. */
export interface TelegramOutbox {
  /** false when dropped (disabled kind, full, duplicate). */
  push(item: QueuedItem): boolean;
  start(): void;
  stop(): Promise<void>;
  size(): number;
}

/** Dependencies of the poller (Group A, telegram.poller.ts). */
export interface PollerDeps {
  store: TelegramStore;
  api: () => TgApi | null;
  /** Called after the offset moved past `u` (M5). */
  onUpdate: (u: TgUpdate) => void | Promise<void>;
  /** 401: the token is dead; polling stops. */
  onDead: () => void;
  /** A 409 that outlived the retry window (on) or cleared (off) (M6). */
  onConflict: (on: boolean) => void;
  now: Clock;
}

/** The long-polling loop: deleteWebhook at start, then getUpdates with allowed_updates [message, callback_query]. */
export interface TelegramPoller {
  start(): void;
  stop(): Promise<void>;
  lastPollAt(): number | null;
  conflict(): boolean;
}

/** What Group B's factories receive: the open telegram.db and the clock. */
export interface TelegramDbDeps {
  db: Database;
  now: Clock;
}

/** What the screenshot sender (telegram.photo.ts) uses of the running channel. */
export interface PhotoDeps {
  settings: () => TelegramSettings;
  owner: () => PairedOwner | null;
  api: () => TgApi | null;
  /** Masks secrets in the caption (M9). */
  redact: (text: string) => string;
  /** Queues the owner's Send/Discard question (ask mode). */
  push: (item: OutItem) => boolean;
  issue: TelegramCallbacks["issue"];
  managers: () => ManagerRecord[];
  nameOf: (managerId: string) => string;
  /** The owner's quiet hours are on at `now`: a photo goes out silently. */
  quiet: (now: number) => boolean;
  now: Clock;
  log: (line: string) => void;
  /** Registered project folders: allowed with the default folders. */
  projects?: () => string[];
  /** Keeps a sent file in the conversation history. */
  record?: (m: SentMedia) => void;
  /** test-only: the app folder no screenshot may come from (default `appDir()`). */
  appDir?: string;
  /** test-only: the home folder (default `$HOME`). */
  home?: string;
}

/** Screenshots to the owner: the `telegram.photo` verb and the answer to its Send/Discard buttons. */
export interface TelegramPhotos {
  handlers: HostHandlers;
  /** A redeemed `photo.send` or `photo.discard`; returns the text shown to the owner. */
  answer(g: CallbackGrant, by: string): Promise<string>;
}

/** What `createTokenService` receives. `apiFor` builds a client for a candidate token (tests pass the fake's base URL there). */
export interface TokenDeps {
  store: TelegramStore;
  apiFor: (token: string) => TgApi;
  now: Clock;
}
