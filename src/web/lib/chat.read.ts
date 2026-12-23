// Which answer the owner has read to its end, per chat, so a long one he has not read opens at its first line.
import { fnv1a32 } from "./color.tokens.ts";

/** localStorage key of the last answer read in a chat. */
const readKey = (chatId: string): string => `cm-chat-read:${chatId}`;
/** The end of an answer stays on screen this long before it counts as read. */
export const READ_AFTER_MS = 2000;

/** The mark of the last answer read in this chat; null when none is known (or storage is blocked). */
export function readAnswer(chatId: string, store?: Pick<Storage, "getItem">): string | null {
  try { return (store ?? localStorage).getItem(readKey(chatId)); } catch { return null; }
}
export function saveAnswerRead(chatId: string, mark: string, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(readKey(chatId), mark); } catch { /* storage blocked: the answer opens at its first line again */ }
}

interface Said { id: string; role: string; text: string }
/** Names an answer by its text: the same one has another id live than in the transcript. */
const markOf = (text: string): string => `${text.trim().length}-${fnv1a32(text.trim()).toString(36)}`;

/**
 * Where "New" stands, and so where the chat opens: the first answer he has not read since his own last message (`own`; what he
 * wrote after an answer he had read), after the one `read` names. Null when all is read, or when nothing is known of his reading.
 */
export function firstUnread<T extends Said>(items: readonly T[], read: string | null, own: (m: T) => boolean): string | null {
  if (!read) return null;
  let answers: T[] = [];
  let open = false; // the last answer may still be followed by more words of the same turn: those are the answer then
  for (const m of items) {
    if (m.role === "user") { open = false; if (own(m)) answers = []; }
    else if (m.role === "assistant" && m.text.trim()) { if (open) answers.pop(); answers.push(m); open = true; }
  }
  return answers[answers.findIndex((a) => markOf(a.text) === read) + 1]?.id ?? null;
}

/**
 * The finished answer a chat ends with: the last thing said (`live`, else the transcript), when it is Claude's, in words, and nothing
 * runs. `mark` is what `readAnswer` remembers of it.
 */
export function answerFor(live: readonly Said[], earlier: readonly Said[], running: boolean): { id: string; mark: string } | null {
  const last = live.at(-1) ?? earlier.at(-1);
  const text = last?.text.trim();
  return !running && last?.role === "assistant" && text ? { id: last.id, mark: markOf(text) } : null;
}
