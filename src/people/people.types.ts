// The private chat between two people whose devices are linked ("people chat"): wire format, limits, and the answers of
// /api/people-chat. No agent reads any of this. Pure types and constants: the page imports this file too.
// Every `device` is a linked device's 16-character id, every time is epoch milliseconds, every binary field is base64.

// ---------------------------------------------------------------- wire

/** Envelope version of people chat; the manager chat (v 1) refuses it and the other way round. */
export const PEOPLE_VERSION = 2;

/** First byte of the ciphertext field, before the header of that frame. */
export const FRAME = { control: 0, content: 1, chunk: 2 } as const;
export type FrameKind = (typeof FRAME)[keyof typeof FRAME];

/** What a device can do in people chat; anything it does not announce is never sent to it. Unknown names are ignored. */
export type Cap = "text" | "file" | "secret";
export const OWN_CAPS: readonly Cap[] = ["text", "file"];

/** A public prekey: its id (1 to 2^32-1, random; 0 on the wire means "none") and its raw X25519 key. */
export interface Pre { id: number; pub: string }

/**
 * Public keys for one contact. `opks` are ALL one-time keys still on offer, so a newer hello replaces an older one. `at` only ever
 * grows: an older hello is refused, or the relay could bring back spent keys. `ack`: the `at` of the last hello we took from them,
 * 0 for none (they then send theirs again). `sig`: Ed25519 over all of it plus both device ids.
 */
export interface Hello { t: "hello"; at: number; ack: number; caps: string[]; spk: Pre; opks: Pre[]; sig: string }
export interface ReceiptItem { id: string; s: "delivered" | "read" }

/** Ids and states only, under the static key (no forward secrecy needed). `file` and `id` are wire ids. */
export type Control =
  | Hello
  | { t: "rcpt"; items: ReceiptItem[] }
  /** Chunks still missing as [first, last] pairs; an empty list means the file is complete and its hash is right. `at` grows per file: an older report is ignored. */
  | { t: "have"; file: string; at: number; missing: [number, number][] }
  /** `delete`: the sender's own message with this id goes on both sides. `cancel`: this file is not sent or wanted any more. */
  | { t: "delete" | "cancel"; id: string };

/** A file as its message announces it. `id`: 32 hex digits, `sha256`: 64 hex digits, `key`: a random AES-256 key for this file. */
export interface FileHead { id: string; name: string; size: number; sha256: string; key: string; chunks: number; thumb?: string }
/** `at` and `n`: when the sender wrote it and its number in this chat (from 1), sealed so the relay can't set them. `re`: the id of the message this answers. */
export type Content = { t: "msg"; at: number; n: number; text: string; re?: string; file?: FileHead };

// ---------------------------------------------------------------- limits

export const TEXT_MAX_CHARS = 8000;
export const NICKNAME_MAX_CHARS = 40;
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
/** A preview picture inside the message, in decoded bytes. */
export const THUMB_MAX_BYTES = 12 * 1024;
export const CHUNK_BYTES = 48_000;
export const CHUNKS_MAX = Math.ceil(FILE_MAX_BYTES / CHUNK_BYTES);
/** Largest plaintext of one envelope: with frame, header and base64 it stays under the relay's 64 KiB. */
export const PLAIN_MAX_BYTES = 48_000;
export const CONTROL_ITEMS_MAX = 200;
/** New files are refused below this much free disk. */
export const FILE_KEEP_FREE_BYTES = 1024 ** 3;

const DAY_MS = 86_400_000;
export const OPK_COUNT = 60;
export const OPK_RESTOCK_BELOW = 20;
export const SPK_RENEW_MS = 7 * DAY_MS;
export const SPK_KEEP_MS = 30 * DAY_MS;

// ---------------------------------------------------------------- what the page shows

/** clock, one tick, two ticks, two coloured ticks, "Not sent. Try again" */
export type SendState = "waiting" | "sent" | "delivered" | "read" | "failed";
export type KeepDays = 0 | 7 | 90;
export const KEEP_DAYS: readonly KeepDays[] = [0, 7, 90];

/**
 * staged: uploaded, not in a message yet. moving: being sent or received. done: complete and checked (a sent file: they have it).
 * nospace: not fetched, this disk is too full. broken: arrived with the wrong hash and removed. cancelled. gone: deleted here.
 */
export type FileState = "staged" | "moving" | "done" | "nospace" | "broken" | "cancelled" | "gone";
/** Why a moving file stands still; `until`: when it goes on, if known. */
export interface FilePause { why: "hour" | "day" | "offline"; until: number | null }

export interface FileView {
  /** For GET /files/:id. A sent file can be opened here at once, a received one when `done`. */
  id: string;
  name: string;
  size: number;
  state: FileState;
  /** Bytes the receiving side has. */
  moved: number;
  /** Shown as a picture: by its content png, jpeg, gif or webp. Everything else is download only. */
  picture: boolean;
  /** Can run programs: show the warning before opening. */
  program: boolean;
  /** Small preview picture, base64. */
  thumb: string | null;
  /** The picture's own width and height, when known before its bytes are; else the preview's shape counts. */
  shape?: { width: number; height: number };
  pause: FilePause | null;
}

/** The message an answer quotes; text cut to one line. `gone`: deleted or not here. */
export interface QuoteView { id: string; mine: boolean; text: string; fileName: string | null; gone: boolean }

export interface MessageView {
  /** Unique within the chat together with `mine`. */
  id: string;
  mine: boolean;
  /** Order in the chat (as it arrived here) and the cursor for paging and reading. */
  seq: number;
  /** When it was written, by the writer's clock; when that can't be right, when it arrived. */
  at: number;
  /** A message they wrote later was here first: "Arrived late". */
  late?: true;
  /** deleted: "This message was deleted". unknown: "Update claude-manager to open this message." Both have empty text.
   * joined: they joined with the owner's code; the text is the name their device had then. Made here, never sent. */
  kind: "msg" | "deleted" | "unknown" | "joined";
  text: string;
  quote: QuoteView | null;
  file: FileView | null;
  /** Null for a message of the other person. */
  state: SendState | null;
}

/** linked; blocked by the owner; unlinked: old messages stay, nothing can be sent. */
export type ChatLink = "linked" | "blocked" | "unlinked";
/**
 * ready; waiting: no hello from them yet; old: they were online but their claude-manager has no people chat; clock: their hello was
 * refused because its time is far ahead ("The clock of one of the two computers is wrong").
 */
export type ChatReady = "ready" | "waiting" | "old" | "clock";

export interface ChatSummary {
  device: string;
  /** The name their device carries. */
  name: string;
  /** The owner's own name for them, or null. */
  nickname: string | null;
  link: ChatLink;
  ready: ChatReady;
  /** What their side can take; empty until `ready`. */
  caps: Cap[];
  online: boolean;
  lastSeen: number | null;
  muted: boolean;
  /** Days messages are kept here; 0: until deleted. */
  keep: KeepDays;
  unread: number;
  /** `seq` grows as messages arrive here, so it tells what is new; `at` is the writer's clock. */
  last: { seq: number; at: number; mine: boolean; kind: MessageView["kind"]; text: string; fileName: string | null; state: SendState | null } | null;
}

// ---------------------------------------------------------------- routes under /api/people-chat

/** GET / : chats with the newest message first, then contacts without messages by name. `unread` leaves muted chats out. */
export interface ChatListAnswer { chats: ChatSummary[]; unread: number; settings: PeopleSettings }
export interface PeopleSettings {
  /** Read receipts, both ways: off also hides theirs. */
  receipts: boolean;
}

/** GET /:device?before=<seq>&limit=<n> : messages oldest first. `firstUnread`: seq for the "3 new messages" line. */
export interface ChatAnswer { chat: ChatSummary; messages: MessageView[]; more: boolean; firstUnread: number | null }
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;

/** POST /files : raw bytes as the body, the name URI-encoded in this header. */
export const FILE_NAME_HEADER = "x-file-name";
export interface UploadAnswer { file: FileView }

/**
 * POST /:device/send : a new message (text, a file, or both), or a failed one again. `file`: id from POST /files. `key`: made by the
 * page, 8 to 64 of A-Z a-z 0-9 _ -; the same key in the same chat again answers with the message that exists, so nothing is sent twice.
 */
export type SendBody = { text: string; re?: { id: string; mine: boolean }; file?: string; thumb?: string; key?: string } | { retry: string };
export interface SendAnswer { message: MessageView }

/** POST /:device/read : everything up to this seq was seen. */
export interface ReadBody { upTo: number }
export interface ReadAnswer { unread: number }

/** PATCH /:device ; nickname "" takes it away. */
export interface ChatPatch { nickname?: string; muted?: boolean; keep?: KeepDays }
export interface ChatPatchAnswer { chat: ChatSummary }
/** PATCH /settings */
export type SettingsPatch = Partial<PeopleSettings>;
export interface SettingsAnswer { settings: PeopleSettings }

/**
 * DELETE /:device and DELETE /:device/messages/:id?mine=1|0&both=1|0 ; `both` (own messages only, 0 when missing): their copy goes too.
 * Only here, they are not told: a file of it that is still on its way still reaches them, a message that never left is not sent.
 */
export interface DeleteAnswer { ok: true; both: boolean }

/** Any refusal: `error` is a sentence for the owner, `code` for the page. */
export type PeopleErrorCode =
  | "privacy" | "agent" | "unlinked" | "blocked" | "no-chat" | "no-message" | "no-file" | "no-cap" | "too-long" | "empty"
  | "too-big" | "disk" | "bad-request";
export interface PeopleError { error: string; code: PeopleErrorCode }

/** Tells open pages to fetch again; carries no content and not who wrote. */
export interface PeopleChatEvent { type: "peopleChat"; sound: boolean; port: number; at: number }
