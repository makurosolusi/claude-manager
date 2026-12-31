// His own Telegram conversations inside the Messages card (docs/plans/messages-card-t2609.md, step 3): the answers of /api/chats.
// The owner's page only; no agent reads any of this. Pure types and constants: the page imports this file too.
// Every time is epoch milliseconds. A chat's id is Telegram's marked peer id as a string: "123" a person, "-123" a group, "-100123" a supergroup.
import type { MessageView, SendState } from "../people/people.types.ts";

/** Telegram's limit for one message. */
export const CHAT_TEXT_MAX = 4096;
/** Conversations in the list, channels left out. */
export const CHATS_MAX = 60;
/** Messages of one page of a conversation. */
export const CHAT_PAGE = 50;
/** The page asks at least this often while it shows the card: the server closes the connection when nobody asked for CHATS_IDLE_MS. */
export const CHATS_BEAT_MS = 30_000;
export const CHATS_IDLE_MS = 120_000;

// ---------------------------------------------------------------- GET /api/chats

export type ChatsState =
  /** Nothing linked. `app`: the registration is stored, only the QR code is missing. `ended`: he signed this device out from his phone. */
  | { step: "unlinked"; app: boolean; ended: boolean }
  /** Asking Telegram for a QR code. */
  | { step: "start" }
  /** `url`: what the QR code holds. A new one comes by itself before `until`. Never shown as text: who has it can sign in. */
  | { step: "scan"; url: string; until: number }
  /** Two-step verification. `wrong`: the last one was refused. `busy`: one is being checked. */
  | { step: "password"; hint: string | null; wrong: boolean; busy: boolean }
  /** Linked; the first list is on its way. */
  | { step: "connecting" }
  /** `since`: the connection is away since then and comes back by itself; the list is as it was. */
  | { step: "ready"; me: { id: string; name: string }; chats: ChatRow[]; /** Unread messages, muted chats left out. */ unread: number; since: number | null }
  /**
   * No list to show. offline: Telegram can't be reached, tried again by itself. wait: Telegram asks to wait until `until`. app: it refused
   * the registration's numbers, which are forgotten: ask for them again. vault: this computer's secret store can't be read or written.
   */
  | { step: "trouble"; why: "offline" | "wait" | "app" | "vault" | "failed"; until: number | null; linked: boolean };

export interface ChatRow {
  id: string;
  name: string;
  /** self: "Saved Messages". deleted: the account is gone. */
  kind: "person" | "bot" | "group" | "self" | "deleted";
  unread: number;
  /** He marked it as unread by hand. */
  marked: boolean;
  muted: boolean;
  pinned: boolean;
  /** A group with topics: it opens the real Telegram, not here. */
  topics: boolean;
  /** False where only admins may write, or he can't any more. */
  canSend: boolean;
  /** Changes with the picture; null: none, show initials. */
  avatar: string | null;
  /** This chat in Telegram's own web app. */
  web: string;
  /** Grows with every change inside this chat (new, edited, deleted, read): an open conversation is read again only then. */
  rev: number;
  last: { seq: number; at: number; mine: boolean; /** Who, in a group. */ from: string | null; text: string; media: ChatMedia["kind"] | null; event: ChatEvent | null; state: SendState | null } | null;
}

// ---------------------------------------------------------------- GET /api/chats/:chat?before=<seq>&limit=<n>

/** What a message carries that is not shown here, but in the real Telegram. A photo is shown: it comes as `file`. */
export interface ChatMedia {
  kind: "photo" | "video" | "round" | "voice" | "audio" | "file" | "sticker" | "gif" | "location" | "contact" | "poll" | "other";
  /** File name, song title, a sticker's emoji, the poll's question, the contact's name. */
  name: string | null;
  size: number | null;
  seconds: number | null;
  /** A sticker, video, round video or GIF: "<chat>/<message>" of its still picture, for GET /api/chats/<chat>/photo/<message>. */
  still?: string;
}
/** A line of Telegram itself, in the middle. `who`: the person it is about. */
export interface ChatEvent {
  what: "call" | "missed" | "joined" | "left" | "pinned" | "title" | "photo" | "created" | "other";
  who: string | null;
  /** The new title. */
  text: string | null;
  seconds: number | null;
}
/**
 * `seq` and `id` are Telegram's message id. `kind` is always "msg"; an `event` has empty text. `file` is set for a photo only, as a
 * picture that is "done": its id is "<chat>/<message>", for GET /api/chats/<chat>/photo/<message>. `quote.id` is "" when the quoted
 * message is not in this conversation, so there is nothing to go to.
 */
export interface ChatMessage extends MessageView {
  /** Who wrote it, in a group; null for his own and in a chat with one person. */
  from: { id: string; name: string } | null;
  /** Who wrote the quoted message, in a group. */
  quoteFrom: string | null;
  /** What the quoted message carries, for one without words: `quote.fileName` holds its name, when it has one. */
  quoteMedia: ChatMedia["kind"] | null;
  /** The name it was forwarded from. */
  forwarded: string | null;
  edited: boolean;
  media: ChatMedia | null;
  event: ChatEvent | null;
}
/**
 * Messages oldest first. `firstUnread`: where the "3 new messages" line goes, only on the newest page; null when nothing is unread.
 * It can be older than this page: then it is the number after the last read message, and there may be no message with that number.
 */
export interface ChatPage { chat: ChatRow; messages: ChatMessage[]; more: boolean; firstUnread: number | null }

// ---------------------------------------------------------------- writes

/** POST /link : starts the QR sign-in and answers with the state. With `id` and `hash` the registration is stored first. */
export interface LinkBody { id?: number; hash?: string }
/** POST /password : answers with the state. */
export interface PasswordBody { password: string }
/** DELETE /link : signs out at Telegram and forgets the session; `?app=1` forgets the registration too. Answers with the state. */

/** POST /:chat/send : `re` answers a message. `key`: 32 hex digits made by the page; the same key again never sends twice. */
export interface ChatSendBody { text: string; key: string; re?: number }
export interface ChatSendAnswer { message: ChatMessage }
/** POST /:chat/read : everything up to this message was on his screen. */
export interface ChatReadBody { upTo: number }
export interface ChatReadAnswer { unread: number }

/**
 * Any refusal: `code` picks the page's words, `error` is a plain English sentence. unsure: a message was handed to Telegram and no answer
 * came, so it may be there; the same key again finds out. agent with status 409: an agent's browser is open, so the chats stay hidden.
 */
export interface ChatsError {
  error: string;
  code: "agent" | "privacy" | "unlinked" | "no-chat" | "no-message" | "no-write" | "wait" | "offline" | "too-long" | "empty" | "bad-request" | "unsure" | "failed";
  /** wait: when it may be tried again. */
  until?: number;
}

// ---------------------------------------------------------------- what the page hears

/** Sent on /api/managers/ws to every open page, at most once a CHATS_FRAME_MS: something changed, ask GET /api/chats again. Holds nothing of the messages. */
export interface ChatsFrame { type: "chats" }
export const CHATS_FRAME_MS = 700;

// ---------------------------------------------------------------- pictures

/**
 * GET /:chat/avatar?v=<ChatRow.avatar> and GET /:chat/photo/<message> answer with the picture's bytes. Every read carries the page
 * token, so the page fetches them itself and draws a blob; a plain link in an <img> is refused.
 */
