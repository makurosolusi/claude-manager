import type { Chat, Dialog, FileDownloadLocation, Message, MessageAction, MessageMedia, Peer, Photo, User } from "@mtcute/core";
import type { FileView, QuoteView } from "../people/people.types.ts";
import type { MutedByDefault } from "./chats.mtcute.ts";
import type { ChatEvent, ChatMedia, ChatMessage, ChatRow } from "./chats.types.ts";

// Telegram's objects as the contract's plain ones. Pure, and only types of the library: loading this never loads it. Its getters
// throw on things it does not know (a new kind of media, a person missing from the answer), so each part is read on its own.

/** The longest text of a list row or a quote. */
const LINE_MAX = 200;
/** Photos are shown at most this wide or high. */
const PHOTO_MAX_PX = 1280;
/** A sticker's own file is shown up to this size, else its thumbnail up to this side. */
const STICKER_MAX_BYTES = 1024 * 1024;
const STICKER_MAX_PX = 512;
/** The still of a video or a GIF is small: it takes the icon's place. */
const STILL_MAX_PX = 320;
/** Telegram's own notices: nobody reads an answer there. */
const SERVICE_ACCOUNT = 777000;
/** Shown when an account has no name at all. */
const NO_NAME = "No name";
/** Marked ids of supergroups and channels are below this ("-100…"). */
const CHANNELS_BELOW = -1_000_000_000_000;

/** Everything needed to read one chat's messages. */
export interface MapContext { selfId: number; /** The marked id of the chat. */ chat: number; group: boolean; /** He and only he: "Saved Messages". */ self: boolean; /** Last message of his that they read. */ readOut: number }
/** One conversation as the feed keeps it. */
export interface MappedChat { row: Omit<ChatRow, "rev">; ctx: MapContext; /** Last message he read. */ readIn: number; avatarAt: FileDownloadLocation | null }
/** `re`: the message it answers, when that has to be looked up in this chat. */
export interface MappedMessage { message: ChatMessage; re: number | null; photoAt: FileDownloadLocation | null }

/** `fn`, or `other` when the library can't read that part. */
function maybe<T>(fn: () => T, other: T): T {
  try {
    return fn();
  } catch {
    return other; // unknown to this version of the library: shown without it, never a broken conversation
  }
}
const oneLine = (s: string): string => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1).toWellFormed().trimEnd()}…` : line;
};
export const isChannelId = (id: number): boolean => id < CHANNELS_BELOW;

// ---------------------------------------------------------------- people and chats

const personName = (u: { firstName?: string; lastName?: string; username?: string }): string =>
  [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.username || NO_NAME;

/** Never the phone number, also not when there is nothing else. */
export function nameOf(p: Peer | { type: "anonymous"; displayName: string }): string {
  // Not the library's own name: it calls everybody without a first name deleted.
  if (p.type === "user") return p.isDeleted ? "Deleted account" : personName(p.raw);
  return p.displayName.trim() || (p.type !== "anonymous" && p.username) || NO_NAME;
}

function webOf(id: number, username: string | null): string {
  const inside = isChannelId(id) ? id - CHANNELS_BELOW : id;
  return `https://web.telegram.org/k/#${username ? `@${username}` : inside}`;
}

function canWrite(c: Chat): boolean {
  if (c.isBanned || !c.isMember || (c.raw._ === "chat" && c.raw.deactivated)) return false;
  if (c.isCreator || c.isAdmin) return true;
  // Two separate bans: no messages at all, or no plain text.
  return [c.permissions, c.defaultPermissions].every((p) => !p || (p.canSendMessages && p.canSendText));
}

/** Null also for a kind of chat the library does not know. */
const chatTypeOf = (c: Chat) => maybe(() => c.chatType, null);
/** A channel that only posts: not listed, and its posts change nothing here. */
export const isBroadcast = (p: Peer): boolean => p.type !== "user" && chatTypeOf(p) === "channel";

/** What only the chat itself says; null: not listed here (channels, communities, a group that moved to a new one). */
function peerPart(p: Peer, selfId: number): Pick<ChatRow, "kind" | "name" | "topics" | "canSend"> | null {
  if (p.type === "user") {
    if (p.id === selfId) return { kind: "self", name: "Saved Messages", topics: false, canSend: true };
    const kind = p.isDeleted ? "deleted" : p.isBot ? "bot" : "person";
    return { kind, name: nameOf(p), topics: false, canSend: !p.isDeleted && p.id !== SERVICE_ACCOUNT };
  }
  const type = chatTypeOf(p);
  if (type === null || isBroadcast(p) || type === "community" || p.migratedToId !== null) return null;
  return { kind: "group", name: nameOf(p), topics: type === "monoforum" || p.isForum === true, canSend: canWrite(p) };
}

/** Null: a conversation this card does not list. Secret chats never come this far: Telegram does not send them. */
export function chatOf(d: Dialog, selfId: number, quiet: MutedByDefault = { people: false, groups: false }): MappedChat | null {
  return maybe(() => {
    const peer = d.peer;
    const part = peerPart(peer, selfId);
    if (!part) return null;
    const ctx: MapContext = { selfId, chat: peer.id, group: part.kind === "group", self: part.kind === "self", readOut: d.lastReadOutgoing };
    const photo = maybe(() => peer.photo?.small ?? null, null);
    const last = maybe(() => d.lastMessage, null);
    return {
      ctx, readIn: d.lastReadIngoing, avatarAt: photo,
      row: {
        id: String(peer.id), ...part,
        unread: d.unreadCount, marked: d.isManuallyUnread === true, muted: d.isMuted ?? (part.kind === "group" ? quiet.groups : quiet.people), pinned: d.isPinned === true,
        avatar: photo && maybe(() => photo.uniqueFileId, null),
        web: webOf(peer.id, peer.username), last: last && lastOf(messageOf(last, ctx).message),
      },
    };
  }, null);
}

const carries = (m: ChatMessage): ChatMedia["kind"] | null => (m.file ? "photo" : m.media?.kind ?? null);

/** The list's line about a message. */
export function lastOf(m: ChatMessage): NonNullable<ChatRow["last"]> {
  return { seq: m.seq, at: m.at, mine: m.mine, from: m.from?.name ?? null, text: oneLine(m.text), media: carries(m), event: m.event, state: m.state };
}

// ---------------------------------------------------------------- what a message carries

const media = (kind: ChatMedia["kind"], name: string | null = null, size: number | null = null, seconds: number | null = null): ChatMedia => ({ kind, name: name || null, size, seconds });

function mediaOf(m: NonNullable<MessageMedia>): ChatMedia | null {
  switch (m.type) {
    case "photo": return media("photo", null, m.fileSize ?? null);
    case "video": return media(m.isRound ? "round" : m.isAnimation ? "gif" : "video", m.fileName, m.fileSize ?? null, m.duration);
    case "voice": return media("voice", null, m.fileSize ?? null, m.duration);
    case "audio": return media("audio", [m.performer, m.title].filter(Boolean).join(" - ") || m.fileName, m.fileSize ?? null, m.duration);
    case "document": return media("file", m.fileName, m.fileSize ?? null);
    case "sticker": case "dice": return media("sticker", m.emoji);
    case "location": case "live_location": return media("location");
    case "venue": return media("location", m.title);
    case "contact": return media("contact", `${m.firstName} ${m.lastName}`.trim()); // the number stays in Telegram
    case "poll": return media("poll", m.question);
    case "webpage": return null; // a link's preview: the link itself is in the text
    case "game": case "invoice": return media("other", m.title);
    default: return media("other");
  }
}

/** The biggest size that still fits the limit, else the smallest there is. The tiny previews inside the message do not count. */
function photoSize(p: Photo): { at: FileDownloadLocation; size: number; shape: NonNullable<FileView["shape"]> } | null {
  const real = p.raw.sizes.filter((s) => s._ === "photoSize" || s._ === "photoSizeProgressive");
  const fits = real.filter((s) => Math.max(s.w, s.h) <= PHOTO_MAX_PX);
  const area = (s: (typeof real)[number]) => s.w * s.h;
  const best = fits.length ? fits.reduce((a, b) => (area(b) > area(a) ? b : a)) : real.length ? real.reduce((a, b) => (area(b) < area(a) ? b : a)) : null;
  const at = best && p.getThumbnail(best.type);
  return at && { at, size: best._ === "photoSize" ? best.size : Math.max(...best.sizes), shape: { width: best.w, height: best.h } };
}

/** The picture that stands for a sticker or a moving picture; never the video or the animation itself. */
function stillOf(m: NonNullable<MessageMedia>): FileDownloadLocation | null {
  if (m.type !== "sticker" && m.type !== "video") return null;
  if (m.type === "sticker" && m.sourceType === "static" && m.fileSize !== undefined && m.fileSize <= STICKER_MAX_BYTES) return m;
  // Not the moving ones, and not the tiny previews inside the message. Smallest first.
  const real = m.thumbnails.filter((t) => t.raw._ === "photoSize" || t.raw._ === "photoSizeProgressive").sort((a, b) => a.width * a.height - b.width * b.height);
  const max = m.type === "sticker" ? STICKER_MAX_PX : STILL_MAX_PX;
  return real.findLast((t) => Math.max(t.width, t.height) <= max) ?? (m.type === "video" ? real[0] ?? null : null);
}
/** A document that destroys itself after one look: nothing of it is shown here. */
const once = (m: Message): boolean => m.raw._ === "message" && m.raw.media?._ === "messageMediaDocument" && m.raw.media.ttlSeconds !== undefined;

const photoFile = (chat: number, id: number, { size, shape }: Pick<NonNullable<ReturnType<typeof photoSize>>, "size" | "shape">): FileView =>
  ({ id: `${chat}/${id}`, name: "photo.jpg", size, state: "done", moved: size, picture: true, program: false, thumb: null, shape, pause: null });

/** The names behind the ids of a service message; an id nobody knows is left out. */
function namesOf(m: Message, ids: number[]): string | null {
  const names = ids.flatMap((id) => {
    const u = m._peers.users.get(id);
    return u?._ === "user" ? [personName(u)] : [];
  });
  return names.join(", ") || null;
}

function eventOf(m: Message): ChatEvent {
  const who = maybe(() => nameOf(m.sender), null);
  const event = (what: ChatEvent["what"], over: Partial<ChatEvent> = {}): ChatEvent => ({ what, who, text: null, seconds: null, ...over });
  const a: MessageAction = maybe(() => m.action, null);
  switch (a?.type) {
    case "call": {
      const missed = a.reason?._ === "phoneCallDiscardReasonMissed" || a.reason?._ === "phoneCallDiscardReasonBusy";
      return event(missed ? "missed" : "call", { seconds: a.duration || null });
    }
    case "group_call_started": return event("call");
    case "group_call_ended": return event("call", { seconds: a.duration || null });
    case "users_added": return event("joined", { who: namesOf(m, a.users) ?? who });
    case "user_joined_link": case "user_joined_approved": case "user_joined_community": case "contact_joined": return event("joined");
    case "user_left": return event("left");
    case "user_removed": return event("left", { who: namesOf(m, [a.user]) });
    case "message_pinned": return event("pinned");
    case "title_changed": return event("title", { text: a.title });
    case "photo_changed": case "photo_deleted": return event("photo");
    case "chat_created": case "channel_created": return event("created", { text: a.title });
    default: return event("other");
  }
}

// ---------------------------------------------------------------- messages

/** A quote from another chat, or one Telegram already spelled out; `re` is set when the message is to be looked up. */
function quoteOf(m: Message, group: boolean): { quote: QuoteView | null; quoteFrom: string | null; re: number | null } {
  const r = maybe(() => m.replyToMessage, null);
  if (!r) return { quote: null, quoteFrom: null, re: null };
  const text = oneLine(r.quoteText);
  if (r.origin === "same_chat") {
    // In a group with topics every message "answers" the topic's first one.
    if (r.id === null || (r.isForumTopic && m.raw.replyTo?._ === "messageReplyHeader" && m.raw.replyTo.replyToTopId === undefined)) return { quote: null, quoteFrom: null, re: null };
    return { quote: { id: String(r.id), mine: false, text, fileName: null, gone: false }, quoteFrom: null, re: r.id };
  }
  const sender = maybe(() => r.sender, null);
  // No id: its number counts in another chat, so there is nothing to go to here.
  return { quote: { id: "", mine: false, text, fileName: null, gone: false }, quoteFrom: group || sender ? sender && nameOf(sender) : null, re: null };
}

/** Fills a quote from the message it answers, once that is at hand. Null: it was deleted. */
export function quoteFrom(m: ChatMessage, target: ChatMessage | null, group: boolean): ChatMessage {
  if (!m.quote) return m;
  if (!target) return { ...m, quote: { ...m.quote, text: "", fileName: null, gone: true }, quoteFrom: null, quoteMedia: null };
  return {
    ...m, quoteFrom: group && !target.mine ? target.from?.name ?? null : null, quoteMedia: carries(target),
    // Telegram lets one quote a part of a message: then those words stay.
    quote: { ...m.quote, mine: target.mine, text: m.quote.text || oneLine(target.text), fileName: target.media?.name ?? null, gone: false },
  };
}

export function messageOf(m: Message, ctx: MapContext): MappedMessage {
  const mine = m.isOutgoing === true || ctx.self;
  const base: ChatMessage = {
    id: String(m.id), seq: m.id, mine, at: m.date.getTime(), kind: "msg", text: m.text, quote: null, file: null,
    state: mine && !m.isService ? (ctx.self || m.id <= ctx.readOut ? "read" : "sent") : null,
    from: null, quoteFrom: null, quoteMedia: null, forwarded: null, edited: m.editDate !== null && m.hideEditMark !== true, media: null, event: null,
  };
  const from = ctx.group && !mine ? maybe(() => ({ id: String(m.sender.id), name: nameOf(m.sender) }), null) : null;
  if (m.isService) return { message: { ...base, from, event: eventOf(m) }, re: null, photoAt: null };

  const { re, ...quoted } = quoteOf(m, ctx.group);
  const message: ChatMessage = { ...base, ...quoted, from, forwarded: maybe(() => m.forward && nameOf(m.forward.sender), null) };
  // Undefined: there is something this version of the library can't read.
  const carried = maybe(() => m.media ?? (hasMedia(m) ? undefined : null), undefined);
  if (carried === undefined) return { message: { ...message, media: media(expiredKind(m)) }, re, photoAt: null };
  const photo = carried?.type === "photo" ? maybe(() => photoSize(carried), null) : null;
  // A photo that destroys itself after one look is only opened in the real Telegram.
  if (photo && carried?.type === "photo" && carried.ttlSeconds === null) return { message: { ...message, file: photoFile(ctx.chat, m.id, photo) }, re, photoAt: photo.at };
  const what = carried && maybe(() => mediaOf(carried), media("other"));
  const still = carried && !once(m) ? maybe(() => stillOf(carried), null) : null;
  return { message: { ...message, media: what && still ? { ...what, still: `${ctx.chat}/${m.id}` } : what }, re, photoAt: still };
}

/** Media the library gives no object for: gone, or newer than it. A link still waiting for its preview is no media. */
function hasMedia(m: Message): boolean {
  if (m.raw._ !== "message") return false;
  return (m.raw.media !== undefined && m.raw.media._ !== "messageMediaEmpty" && m.raw.media._ !== "messageMediaWebPage") || m.raw.richMessage !== undefined;
}
const expiredKind = (m: Message): ChatMedia["kind"] => (m.raw._ === "message" && m.raw.media?._ === "messageMediaPhoto" ? "photo" : "other");

export const meOf = (u: User): { id: string; name: string } => ({ id: String(u.id), name: nameOf(u) });
