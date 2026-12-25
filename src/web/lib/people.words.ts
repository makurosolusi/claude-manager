import { FILE_MAX_BYTES, type ChatSummary, type FilePause, type FileView, type KeepDays, type MessageView, type SendState } from "../../people/people.types.ts";
import { fmtBytes } from "@/components/chat.images.tsx";
import { words } from "../../lang/lang.ts";
import { shown } from "./inbox.thread.view.ts";
import type { Trouble } from "./people.client.ts";
import { PEOPLE_SAY } from "./people.say.ts";
import { daysAgo, timeLabel } from "./telegram.history.client.ts";

// Every sentence of the people chat, apart from drawing it (the text itself is in people.say.ts). Names and file names come from
// other devices: `shown` writes out characters that hide or reorder text.

const MB = 1024 * 1024;
/** What the hourly limit of file parts comes to (240 parts of 48,000 bytes). */
const HOUR_MB = 11;

/** The owner's name for them, else the name their device carries. */
export const chatName = (c: Pick<ChatSummary, "name" | "nickname">): string => shown(c.nickname?.trim() || c.name.trim() || PEOPLE_SAY().unnamed).replace(/\s+/g, " ");

const EMPTY_SAY = words(
  { title: "Connect someone first", line: "Send them a code. Once they join, you can chat here.", receipts: "Works both ways: off also hides when they read yours." },
  { title: "Hubungkan seseorang dulu", line: "Kirim kode kepadanya. Setelah ia bergabung, Anda bisa mengobrol di sini.", receipts: "Berlaku dua arah: jika mati, waktu dia membaca pesan Anda juga tidak terlihat." },
);
export const NO_CONTACTS = { get title() { return EMPTY_SAY().title; }, get line() { return EMPTY_SAY().line; } };
export const receiptsHint = (): string => EMPTY_SAY().receipts;

export const troubleText = (t: Trouble): string => (t.kind === "privacy" ? PEOPLE_SAY().privacy : t.kind === "offline" ? PEOPLE_SAY().offlineApp : t.text);

/** Why messages wait, by the chat's `ready` word. Looked up as text, so a word this page does not know yet shows nothing. */
const READY_LINES: Readonly<Record<string, (name: string, at: { heard: boolean; online: boolean }) => string>> = {
  waiting: (n, { heard, online }) => (!heard ? PEOPLE_SAY().waitsOld(n) : online ? PEOPLE_SAY().connecting(n) : PEOPLE_SAY().waitsComputer(n)),
  old: (n) => PEOPLE_SAY().tooOld(n),
  clock: () => PEOPLE_SAY().wrongClock,
};
/** `heard`: something of theirs reached this computer before. */
export const readyLine = (ready: string, name: string, { heard = true, online = false }: { heard?: boolean; online?: boolean } = {}): string | null =>
  (Object.hasOwn(READY_LINES, ready) ? READY_LINES[ready]!(name, { heard, online }) : null);
/** Their computer is off and the newest message, the owner's, has not reached it. */
export const offlineLine = (c: Pick<ChatSummary, "ready" | "online">, name: string, newest: Pick<MessageView, "state"> | undefined): string | null =>
  c.ready === "ready" && !c.online && (newest?.state === "waiting" || newest?.state === "sent") ? PEOPLE_SAY().isOffline(name) : null;

/** Said instead of the box when nothing can be sent; null while linked. */
export function closedLine(c: Pick<ChatSummary, "link">, name: string): string | null {
  if (c.link === "unlinked") return PEOPLE_SAY().unlinked(name);
  return c.link === "blocked" ? PEOPLE_SAY().youBlocked(name) : null;
}

/** Why no file can go to them, or null. Before their first sign of life nobody knows, so it is allowed. */
export const noFiles = (c: Pick<ChatSummary, "ready" | "caps">, name: string): string | null =>
  c.ready === "ready" && !c.caps.includes("file") ? PEOPLE_SAY().noFiles(name) : null;

const TICKS = { waiting: "tickWaiting", sent: "tickSent", delivered: "tickDelivered", read: "tickRead", failed: "tickFailed" } as const satisfies Record<SendState, string>;
export const tickLabel = (s: SendState): string => PEOPLE_SAY()[TICKS[s]];

const iso = (at: number): string => new Date(at).toISOString();
export const clock = (at: number): string => timeLabel(iso(at));
const numericDay = (at: number, now: number): string => {
  const d = new Date(at);
  return PEOPLE_SAY().numericDay(d.getDate(), d.getMonth() + 1, d.getFullYear() === new Date(now).getFullYear() ? "" : `/${d.getFullYear()}`);
};

/** The time in the list: 14:05 today, "Yesterday", then 12/20. */
export function listTime(at: number, now: number): string {
  const days = daysAgo(iso(at), now);
  return days === 0 ? clock(at) : days === 1 ? PEOPLE_SAY().yesterday : numericDay(at, now);
}

/** Under the name in a conversation. */
export function seenText(c: Pick<ChatSummary, "online" | "lastSeen">, now: number): string {
  const t = PEOPLE_SAY();
  if (c.online) return t.online;
  if (c.lastSeen === null) return t.unseen;
  const days = daysAgo(iso(c.lastSeen), now);
  if (days === 0) return t.seenToday(clock(c.lastSeen));
  return days === 1 ? t.seenYesterday(clock(c.lastSeen)) : t.seenOn(numericDay(c.lastSeen, now));
}

/** The last line of a row in the list, without the ticks. */
export function lastLine(last: ChatSummary["last"]): string {
  const t = PEOPLE_SAY();
  if (!last) return t.noMessages;
  if (last.kind === "deleted") return t.deleted;
  if (last.kind === "unknown") return t.unknown;
  if (last.kind === "joined") return t.joinedCode;
  const text = last.text.trim() || (last.fileName ? shown(last.fileName) : "");
  return (last.mine ? t.youSaid(text) : text).replace(/\s+/g, " ");
}

/** One decimal, none when it is round, never rounded down to the limit itself. */
const megabytes = (n: number): string => PEOPLE_SAY().mb(Math.ceil((n / MB) * 10) / 10);
export function fileProblem(f: Pick<File, "size">): string | null {
  if (f.size === 0) return PEOPLE_SAY().emptyFile;
  return f.size > FILE_MAX_BYTES ? PEOPLE_SAY().bigFile(megabytes(f.size), megabytes(FILE_MAX_BYTES)) : null;
}

/** Why a file stands still, and when it goes on. */
export function pauseText(p: FilePause, mine: boolean, name: string, now: number): string {
  const t = PEOPLE_SAY();
  if (p.why === "offline") return t.goesOn(name);
  const sameDay = p.until !== null && daysAgo(iso(p.until), now) === 0;
  const rest = p.until === null ? t.restLater : sameDay ? t.restAt(clock(p.until)) : t.restTomorrow(clock(p.until));
  if (!mine) return rest;
  return p.why === "hour" ? t.hourFull(HOUR_MB, rest) : t.dayFull(rest);
}

/** The line under a file's name: its size, how far it is, or what became of it. */
export function fileText(f: FileView, mine: boolean, name: string, now: number): string {
  const t = PEOPLE_SAY();
  const size = fmtBytes(f.size);
  switch (f.state) {
    case "staged": return size;
    case "moving": {
      const line = (mine ? t.sendingOf : t.receivingOf)(fmtBytes(Math.min(f.moved, f.size)), size);
      return f.pause ? `${line}. ${pauseText(f.pause, mine, name, now)}` : line;
    }
    case "done": return size;
    case "nospace": return t.noSpace(size);
    case "broken": return t.broken(name);
    case "cancelled": return t.cancelled;
    case "gone": return t.gone;
  }
}

/** Bytes are here and may be opened or saved. */
export const canOpen = (f: Pick<FileView, "state">, mine: boolean): boolean => f.state === "done" || (mine && (f.state === "moving" || f.state === "staged"));

export const unreadLine = (n: number): string => PEOPLE_SAY().unread(n);
export const badgeText = (n: number): string => (n > 99 ? "99+" : String(n));

export const keepLabel = (days: KeepDays): string => PEOPLE_SAY()[({ 0: "keepForever", 90: "keep90", 7: "keep7" } as const)[days]];

/** Everything some program shows as a new line, the Unicode separators included. */
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\p{Zl}\p{Zp}]/u;
const NEXT_LINE = "\n    ";
/** A name as the export's lines carry it: without what a head is made of, and never just "You" (in either language). */
function exportWho(name: string): string {
  const plain = name.split(LINE_BREAK).join(" ").replace(/[[\]:\s]+/g, " ").trim();
  return /^(you|anda)$/i.test(plain) ? PEOPLE_SAY().yourContact(plain) : plain;
}

/**
 * The chat as a text file. A message starts with "[date time] name:" at the left edge and its further lines are indented, so nothing
 * a person writes, or calls themselves or a file, can pass for another message.
 */
export function exportText(contact: string, messages: readonly MessageView[], now: number): string {
  const t = PEOPLE_SAY();
  const name = exportWho(contact);
  const stamp = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${clock(at)}`; };
  const lines = messages.map((m) => {
    const body = m.kind === "deleted" ? `(${t.deleted})` : m.kind === "unknown" ? `(${t.unknown})` : m.kind === "joined" ? `(${t.joinedCode})`
      : [m.file ? t.exportFile(`${m.file.name.split(LINE_BREAK).join(" ")}, ${fmtBytes(m.file.size)}`) : "", m.text].filter(Boolean).join("\n");
    return `[${stamp(m.at)}] ${m.mine ? t.you : name}: ${body.split(LINE_BREAK).join(NEXT_LINE)}`;
  });
  return `${t.exportHead(name, stamp(now))}\n\n${lines.join("\n")}\n`;
}
/** A file name any system takes. */
export const exportName = (name: string): string => `chat-${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "messages"}.txt`;
