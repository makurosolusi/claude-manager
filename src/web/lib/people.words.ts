import { FILE_MAX_BYTES, type ChatSummary, type FilePause, type FileView, type KeepDays, type MessageView, type SendState } from "../../people/people.types.ts";
import { fmtBytes } from "@/components/chat.images.tsx";
import { words } from "../../lang/lang.ts";
import { shown } from "./inbox.thread.view.ts";
import type { Trouble } from "./people.client.ts";
import { daysAgo, timeLabel } from "./telegram.history.client.ts";

// Every sentence of the people chat, apart from drawing it. Names and file names come from other devices: `shown` writes out
// characters that hide or reorder text.

const MB = 1024 * 1024;
/** What the hourly limit of file parts comes to (240 parts of 48,000 bytes). */
const HOUR_MB = 11;

/** The owner's name for them, else the name their device carries. */
export const chatName = (c: Pick<ChatSummary, "name" | "nickname">): string => shown(c.nickname?.trim() || c.name.trim() || "Unnamed device").replace(/\s+/g, " ");

export const ONLY_YOU = (name: string): string => `Only you and ${name}. Your managers don't see this.`;
const EMPTY_SAY = words(
  { title: "Connect someone first", line: "Send them a code. Once they join, you can chat here.", receipts: "Works both ways: off also hides when they read yours." },
  { title: "Hubungkan seseorang dulu", line: "Kirim kode kepadanya. Setelah ia bergabung, Anda bisa mengobrol di sini.", receipts: "Berlaku dua arah: jika mati, waktu dia membaca pesan Anda juga tidak terlihat." },
);
export const NO_CONTACTS = { get title() { return EMPTY_SAY().title; }, get line() { return EMPTY_SAY().line; } };
export const DELETED = "This message was deleted";
export const UNKNOWN = "Update claude-manager to open this message.";
const JOINED = "Joined with your code";
export const joinedText = (name: string): string => `${name} joined with your code.`;
export const BLOCK_BODY = "Nothing they write reaches you any more. You can unblock them later.";
export const PRIVACY = "Chat is hidden in privacy mode.";
export const OFFLINE = "Can't reach claude-manager on your computer. Trying again…";
export const NOT_SENT = "Not sent. Try again";
export const EXPORT_WARNING = "Anyone who opens this file can read the chat.";
export const receiptsHint = (): string => EMPTY_SAY().receipts;
export const programWarning = (name: string): string => `This file can run programs. Open it only if you expected it from ${name}.`;
export const deleteBothText = (name: string): string => `Deleted here. ${name}'s copy goes when their claude-manager gets this. They may have read or saved it.`;
export const deleteChatText = (name: string): string => `The messages and files on this computer are deleted. ${name} keeps their copy.`;

export const troubleText = (t: Trouble): string => (t.kind === "privacy" ? PRIVACY : t.kind === "offline" ? OFFLINE : t.text);

/** Why messages wait, by the chat's `ready` word. Looked up as text, so a word this page does not know yet shows nothing. */
const READY_LINES: Readonly<Record<string, (name: string, at: { heard: boolean; online: boolean }) => string>> = {
  waiting: (n, { heard, online }) => (!heard ? `${n} has not answered yet. On an older version they press Accept in Inbox, People. Your messages are kept.`
    : online ? `Connecting to ${n}'s computer. Your message goes out in a moment.` : `Waiting for ${n}'s computer. Your message goes out when it is online.`),
  old: (n) => `${n}'s claude-manager is too old for chat. Ask them to update. Your message is kept here and goes out after that.`,
  clock: () => "The clock of one of the two computers is wrong. Set both to the right time; your message is kept here and goes out after that.",
};
/** `heard`: something of theirs reached this computer before. */
export const readyLine = (ready: string, name: string, { heard = true, online = false }: { heard?: boolean; online?: boolean } = {}): string | null =>
  (Object.hasOwn(READY_LINES, ready) ? READY_LINES[ready]!(name, { heard, online }) : null);
/** Their computer is off and the newest message, the owner's, has not reached it. */
export const offlineLine = (c: Pick<ChatSummary, "ready" | "online">, name: string, newest: Pick<MessageView, "state"> | undefined): string | null =>
  c.ready === "ready" && !c.online && (newest?.state === "waiting" || newest?.state === "sent") ? `${name} is offline. Your message arrives when their computer is back.` : null;

/** Said instead of the box when nothing can be sent; null while linked. */
export function closedLine(c: Pick<ChatSummary, "link">, name: string): string | null {
  if (c.link === "unlinked") return `You are no longer connected to ${name}. Old messages stay here.`;
  return c.link === "blocked" ? `You blocked ${name}. Nothing they write reaches you.` : null;
}

/** Why no file can go to them, or null. Before their first sign of life nobody knows, so it is allowed. */
export const noFiles = (c: Pick<ChatSummary, "ready" | "caps">, name: string): string | null =>
  c.ready === "ready" && !c.caps.includes("file") ? `${name}'s claude-manager can't take files yet. Ask them to update.` : null;

const TICKS: Readonly<Record<SendState, string>> = { waiting: "Waiting to be sent", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not sent" };
export const tickLabel = (s: SendState): string => TICKS[s];

const iso = (at: number): string => new Date(at).toISOString();
export const clock = (at: number): string => timeLabel(iso(at));
const numericDay = (at: number, now: number): string => {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()}${d.getFullYear() === new Date(now).getFullYear() ? "" : `/${d.getFullYear()}`}`;
};

/** The time in the list: 14:05 today, "Yesterday", then 12/20. */
export function listTime(at: number, now: number): string {
  const days = daysAgo(iso(at), now);
  return days === 0 ? clock(at) : days === 1 ? "Yesterday" : numericDay(at, now);
}

/** Under the name in a conversation. */
export function seenText(c: Pick<ChatSummary, "online" | "lastSeen">, now: number): string {
  if (c.online) return "online";
  if (c.lastSeen === null) return "not seen yet";
  const days = daysAgo(iso(c.lastSeen), now);
  return days === 0 || days === 1 ? `last seen ${days ? "yesterday" : "today"} at ${clock(c.lastSeen)}` : `last seen ${numericDay(c.lastSeen, now)}`;
}

/** The last line of a row in the list, without the ticks. */
export function lastLine(last: ChatSummary["last"]): string {
  if (!last) return "No messages yet";
  if (last.kind === "deleted") return DELETED;
  if (last.kind === "unknown") return UNKNOWN;
  if (last.kind === "joined") return JOINED;
  const text = last.text.trim() || (last.fileName ? shown(last.fileName) : "");
  return `${last.mine ? "You: " : ""}${text}`.replace(/\s+/g, " ");
}

/** One decimal, none when it is round, never rounded down to the limit itself. */
const megabytes = (n: number): string => `${Math.ceil((n / MB) * 10) / 10} MB`;
export function fileProblem(f: Pick<File, "size">): string | null {
  if (f.size === 0) return "This file is empty.";
  return f.size > FILE_MAX_BYTES ? `This file is ${megabytes(f.size)}. The limit is ${megabytes(FILE_MAX_BYTES)}.` : null;
}

/** Why a file stands still, and when it goes on. */
export function pauseText(p: FilePause, mine: boolean, name: string, now: number): string {
  if (p.why === "offline") return `Continues when ${name} is online.`;
  const sameDay = p.until !== null && daysAgo(iso(p.until), now) === 0;
  const rest = p.until === null ? "The rest continues later." : `The rest continues ${sameDay ? "" : "tomorrow "}at ${clock(p.until)}.`;
  if (!mine) return rest;
  return p.why === "hour" ? `Sent ${HOUR_MB} MB this hour. ${rest}` : `That is all files can use today. ${rest}`;
}

/** The line under a file's name: its size, how far it is, or what became of it. */
export function fileText(f: FileView, mine: boolean, name: string, now: number): string {
  const size = fmtBytes(f.size);
  switch (f.state) {
    case "staged": return size;
    case "moving": return `${mine ? "Sending" : "Receiving"} ${fmtBytes(Math.min(f.moved, f.size))} of ${size}${f.pause ? `. ${pauseText(f.pause, mine, name, now)}` : ""}`;
    case "done": return size;
    case "nospace": return `${size}. Not fetched: this computer has too little free space.`;
    case "broken": return `Arrived damaged and was removed. Ask ${name} to send it again.`;
    case "cancelled": return "Cancelled";
    case "gone": return "No longer on this computer";
  }
}

/** Bytes are here and may be opened or saved. */
export const canOpen = (f: Pick<FileView, "state">, mine: boolean): boolean => f.state === "done" || (mine && (f.state === "moving" || f.state === "staged"));

export const unreadLine = (n: number): string => `${n} new message${n === 1 ? "" : "s"}`;
export const badgeText = (n: number): string => (n > 99 ? "99+" : String(n));

export const KEEP_LABEL: Readonly<Record<KeepDays, string>> = { 0: "Until I delete them", 90: "90 days", 7: "7 days" };
export const keepText = (days: KeepDays, name: string): string => `Messages older than ${days} days are deleted on this computer, now and from here on. ${name} keeps their copy.`;

/** Everything some program shows as a new line, the Unicode separators included. */
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\p{Zl}\p{Zp}]/u;
const NEXT_LINE = "\n    ";
/** A name as the export's lines carry it: without what a head is made of, and never just "You". */
function exportWho(name: string): string {
  const plain = name.split(LINE_BREAK).join(" ").replace(/[[\]:\s]+/g, " ").trim();
  return /^you$/i.test(plain) ? `${plain} (your contact)` : plain;
}

/**
 * The chat as a text file. A message starts with "[date time] name:" at the left edge and its further lines are indented, so nothing
 * a person writes, or calls themselves or a file, can pass for another message.
 */
export function exportText(contact: string, messages: readonly MessageView[], now: number): string {
  const name = exportWho(contact);
  const stamp = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${clock(at)}`; };
  const lines = messages.map((m) => {
    const words = m.kind === "deleted" ? `(${DELETED})` : m.kind === "unknown" ? `(${UNKNOWN})` : m.kind === "joined" ?`(${JOINED})` : [m.file ? `[File: ${m.file.name.split(LINE_BREAK).join(" ")}, ${fmtBytes(m.file.size)}]` : "", m.text].filter(Boolean).join("\n");
    return `[${stamp(m.at)}] ${m.mine ? "You" : name}: ${words.split(LINE_BREAK).join(NEXT_LINE)}`;
  });
  return `Chat with ${name}, saved ${stamp(now)}\n\n${lines.join("\n")}\n`;
}
/** A file name any system takes. */
export const exportName = (name: string): string => `chat-${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "messages"}.txt`;
