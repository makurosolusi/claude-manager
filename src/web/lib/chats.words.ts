import type { ChatEvent, ChatMedia, ChatRow } from "../../chats/chats.types.ts";
import { CHATS_SAY } from "./chats.say.ts";
import { shown } from "./inbox.thread.view.ts";

// What the list and the open conversation both say about a chat, a media message and one of Telegram's own lines.

const oneLine = (text: string): string => shown(text).replace(/\s+/g, " ").trim();

export function chatTitle(c: Pick<ChatRow, "name" | "kind">): string {
  const t = CHATS_SAY();
  return c.kind === "self" ? t.self : oneLine(c.name) || (c.kind === "deleted" ? t.deleted : t.someone);
}

/** Room for the sender in a group's line of the list; the rest is for what was said. */
const SENDER_MAX = 16;
/** The first words of a name that fit: "Rina" of "Rina Kusumawardhani Prabowo". One longer word is cut. */
export function shortName(name: string): string {
  const words = oneLine(name).split(" ");
  let short = words[0]!;
  for (const w of words.slice(1)) {
    if (short.length + 1 + w.length > SENDER_MAX) break;
    short += ` ${w}`;
  }
  const letters = [...short];
  return letters.length > SENDER_MAX ? `${letters.slice(0, SENDER_MAX - 1).join("")}…` : short;
}

/** "3:07" */
export const lengthText = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** "Voice message", "File · budget.pdf", "Sticker 👍". */
export function mediaText(m: Pick<ChatMedia, "kind"> & Partial<Pick<ChatMedia, "name">>): string {
  const word = CHATS_SAY().media[m.kind];
  const name = m.name && oneLine(m.name);
  return name ? `${word}${m.kind === "sticker" ? " " : " · "}${name}` : word;
}

export function eventText(e: ChatEvent): string {
  const t = CHATS_SAY();
  const who = (e.who && oneLine(e.who)) || t.someone;
  switch (e.what) {
    case "call": return t.event.call(who, e.seconds ? lengthText(e.seconds) : "");
    case "title": return t.event.title(who, oneLine(e.text ?? ""));
    default: return t.event[e.what](who);
  }
}
