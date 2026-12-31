import type { MessageView } from "../../people/people.types.ts";
import { linkify, type LinkPart } from "./chat.links.ts";
import { shown } from "./inbox.thread.view.ts";
import { groupRuns, type DayGroup } from "./telegram.history.client.ts";

// How a conversation is laid out and what its text holds. The words of the other person stay plain text: only a bare http(s)
// address becomes a link, under exactly the address it opens.

/** Splits the markdown form `[label](address)` in two, so a label can never stand in for another address. */
const LABEL_JOIN = /(?<=\])(?=\()/;

export function textParts(text: string): LinkPart[] {
  return text.split(LABEL_JOIN).flatMap(linkify).map((p) => (p.kind === "link" ? { ...p, label: shown(p.label) } : p));
}

const EMOJI_ONLY = /^(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}‍️\u{e0020}-\u{e007f}]|\s)+$/u;
const EMOJI_MAX = 3;
/** One to three emoji and nothing else: shown larger. */
export function emojiOnly(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 100 || !EMOJI_ONLY.test(t)) return false;
  return [...new Intl.Segmenter().segment(t.replace(/\s/g, ""))].length <= EMOJI_MAX;
}

/** Longer than this, a message is cut until "Read more". */
export const LONG_CHARS = 1200;
const LONG_LINES = 25;
/** The part of a long message shown at first, or null when all of it fits. */
export function cutLong(text: string): string | null {
  const lines = text.split("\n", LONG_LINES + 1);
  const byLines = lines.length > LONG_LINES ? lines.slice(0, LONG_LINES).join("\n") : text;
  const cut = byLines.length > LONG_CHARS ? byLines.slice(0, LONG_CHARS).replace(/\s\S{0,40}$/, "") : byLines;
  return cut.length < text.length ? cut.replace(/[\ud800-\udbff]$/, "") : null;
}

/**
 * A message as the page keeps it; one still on its way to this computer's dashboard has a `local` key. `unsure`: no answer came, so a
 * failed one may have arrived after all; `error` is then the whole line, without "Not sent". `note`: what goes on by itself while it waits.
 */
export type ShownMessage = MessageView & { local?: { key: string; progress: number | null; error: string | null; url: string | null; unsure?: boolean; note?: string | null } };
export const rowKey = (m: Pick<ShownMessage, "id" | "mine">): string => `${m.mine ? "m" : "t"}-${m.id}`;

export interface RowItem<M extends ShownMessage = ShownMessage> { id: string; at: string; msg: M }
export type ChatDay<M extends ShownMessage = ShownMessage> = DayGroup<RowItem<M>>;

/** Messages in days and runs of one sender. The unread line at `lineSeq` also ends a run. `senderOf`: tells the others apart where there is more than one. */
export function chatDays<M extends ShownMessage>(messages: readonly M[], now: number, lineSeq: number | null, senderOf: (m: M) => string = () => ""): ChatDay<M>[] {
  const rows = messages.map((msg): RowItem<M> => ({ id: rowKey(msg), at: new Date(msg.at).toISOString(), msg }));
  return groupRuns(rows, now, ({ msg }) => `${msg.mine}/${lineSeq !== null && msg.seq >= lineSeq}/${senderOf(msg)}`);
}

/** Their messages from `seq` on. */
export const theirsFrom = (messages: readonly MessageView[], seq: number): number => messages.filter((m) => !m.mine && m.seq >= seq).length;
