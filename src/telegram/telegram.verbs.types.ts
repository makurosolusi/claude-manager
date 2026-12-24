import type { SecretStoreStatus } from "../secrets/secrets.backend.ts";
import type { BotInfo, TgKind, TokenState } from "./telegram.types.ts";

/** What the dashboard shows about the Telegram channel; times are ISO strings. */
export interface TelegramStatus {
  tokenState: TokenState;
  bot: BotInfo | null;
  owner: { id: number; name: string; username: string | null } | null;
  /** The open pairing offer; `candidate` = who sent the code and waits for the owner's confirmation (H3). */
  pair: { link: string; expiresAt: string; candidate: { userId: number; name: string; username: string | null } | null } | null;
  lastPollAt: string | null;
  /** Another getUpdates client (or a webhook) holds the bot. */
  conflict: boolean;
  afk: boolean;
  testAt: string | null;
  /** Manager that receives owner messages: the pinned one (setting `telegram.managerId`) and the one in use now. */
  target: { pinned: string | null; resolved: string | null };
  /** Remotes given the send-only link; `current` = linked with this bot and this owner's chat. */
  remoteLinks: { node: string; linkedAt: string; current: boolean }[];
  /** Whether the owner lets a chat close idle apps on this computer. */
  closeApps: boolean;
  /** Where the host saves secrets now and why (only on `telegram.status`). */
  secretStore?: SecretStoreStatus;
}

type Empty = Record<string, never>;
/** The remotes an unpair or a token change unlinked, per remote; absent when none was linked. */
type TakenBack = { remotes?: NodeLinkResult["results"] };
/** The per-boot dashboard key (`dashboard.key`, read by the dashboard server only): proof a call comes from the dashboard (H3). */
type Keyed = { key?: string };

/**
 * The owner's Telegram verbs. Owner-only: agents and workers get a policy deny on every one (H3).
 * Errors: 400 bad token, 403 a dashboard-only verb without the dashboard key, 404 no candidate or no owner, 409 not paired,
 * token missing or the candidate changed, 502 Telegram unreachable.
 */
export interface TelegramOwnerVerbs {
  /** Without the dashboard key `pair` is null (the pairing link is the dashboard's alone). */
  "telegram.status": { args: Keyed; result: TelegramStatus };
  /** Validates with getMe and stores it; never echoes the token. A new token unlinks every remote (`remotes`). 403 without the dashboard key. */
  "telegram.token.set": { args: Keyed & { token: string }; result: { bot: BotInfo } & TakenBack };
  /** Also unlinks every remote. 403 without the dashboard key. */
  "telegram.token.remove": { args: Keyed; result: { removed: boolean } & TakenBack };
  /** Opens a new pairing offer. 403 without the dashboard key. */
  "telegram.pair": { args: Keyed; result: TelegramStatus };
  /** The owner confirms the candidate the dashboard showed (`userId`); 409 when the candidate changed meanwhile, 403 without the key. */
  "telegram.pair.confirm": { args: Keyed & { userId: number }; result: TelegramStatus };
  /** Also unlinks every remote. 403 without the dashboard key. */
  "telegram.unpair": { args: Keyed; result: TelegramStatus & TakenBack };
  /** 403 without the dashboard key. */
  "telegram.test": { args: Keyed; result: { messageId: number } };
  /** Lets a chat close idle apps, or not. 403 without the dashboard key. */
  "telegram.closeApps.set": { args: Keyed & { on: boolean }; result: TelegramStatus };
  /** 403 without the dashboard key. */
  "telegram.afk": { args: Keyed & { on: boolean }; result: TelegramStatus };
}

/**
 * A screenshot to the owner. The one Telegram verb an agent may reach: the main manager session only (policy
 * `worker:owner-channel` denies workers). 400 a file that fails the checks, 403 an unknown manager, 409 screenshots off,
 * not paired or no token, 429 past the hourly limit.
 */
export interface TelegramPhotoVerbs {
  "telegram.photo": {
    args: { managerId: string; path: string; caption?: string };
    result: { status: "sent"; messageId: number; as: "photo" | "document" | "video" | "animation" } | { status: "asked"; expiresAt: string } | { status: "to-central" };
  };
  /** A screen recording or animation (mp4, webm, gif, webp; 50 MB at most, the bot limit): same rules, folders and screenshots setting as the photo. */
  "telegram.video": TelegramPhotoVerbs["telegram.photo"];
}

/**
 * A short text to the owner. Main manager session only (policy `worker:owner-channel` denies workers). 400 empty text,
 * 429 past the hourly limit. Not linked is an answer (`not-linked`, with the owner's next step), not an error.
 */
export interface TelegramSendVerbs {
  "telegram.send": {
    args: { managerId: string; text: string; cwd?: string };
    result: { status: "queued" | "duplicate" | "to-central" } | { status: "not-linked"; next: string };
  };
}

/** Per remote: linked (or unlinked), and whether the remote reached Telegram. */
export type NodeLinkResult = { results: { node: string; ok: boolean; reachable?: boolean; reason?: string }[] };

/** Give remotes the send-only link (or take it back); dashboard-only like the token verbs. `nodes` absent = every remote. */
export interface TelegramNodeVerbs {
  "telegram.nodes.link": { args: Keyed & { nodes?: string[] }; result: NodeLinkResult };
  "telegram.nodes.unlink": { args: Keyed & { nodes?: string[] }; result: NodeLinkResult };
}

/** A media item of the conversation; `file` is the kept copy under `telegram/media/` (null = not kept). */
export interface TgHistoryMedia { type: "photo" | "video" | "animation" | "document"; name: string; bytes: number; file: string | null }
/** One message of the owner↔bot conversation (history.db); the text is masked. */
export interface TgHistoryItem {
  id: number; at: string; from: "owner" | "bot"; kind: TgKind | "message" | "command"; text: string;
  /** The message this one answers, its text cut to 120 characters. */
  replyTo: { id: number; from: "owner" | "bot"; text: string } | null;
  media: TgHistoryMedia | null; buttons: string[]; forwarded: boolean; viaDashboard: boolean; status: "received" | "sent" | "dropped";
}
/** A message still waiting in the outbox; `id` is `q<outbox id>`. */
export interface TgQueuedItem { id: string; at: string; kind: TgKind; text: string; attempts: number }
/** One page of the conversation, ascending by id; `queued` is filled only on a page without `before`. */
export interface TgHistoryPage { messages: TgHistoryItem[]; more: boolean; queued: TgQueuedItem[]; linked: boolean; bot: { name: string; username: string } | null; hostDown?: true }

/** The conversation the dashboard shows (T-565). Both verbs need the dashboard key (403 without it). */
export interface TelegramHistoryVerbs {
  /** `limit` 1-100 (default 50); `q` (at most 100 chars) filters on the text and the media name. */
  "telegram.history": { args: Keyed & { before?: number; after?: number; limit?: number; q?: string }; result: TgHistoryPage };
  /** A note from the dashboard to the owner's phone, sent by the bot. 400 empty or longer than SEND_TEXT_MAX. */
  "telegram.note": { args: Keyed & { text: string }; result: { status: "queued" } | { status: "not-linked" } };
}

/** Telegram host verbs; `HostVerbs` extends this. */
export interface TelegramVerbs extends TelegramOwnerVerbs, TelegramPhotoVerbs, TelegramSendVerbs, TelegramNodeVerbs, TelegramHistoryVerbs {}

/** Every Telegram verb, for `HOST_VERBS`. */
export const TELEGRAM_VERBS = [
  "telegram.status", "telegram.token.set", "telegram.token.remove", "telegram.pair", "telegram.pair.confirm", "telegram.unpair", "telegram.test", "telegram.afk", "telegram.closeApps.set",
  "telegram.photo", "telegram.video", "telegram.send", "telegram.nodes.link", "telegram.nodes.unlink",
  "telegram.history", "telegram.note",
] as const satisfies readonly (keyof TelegramVerbs)[];
