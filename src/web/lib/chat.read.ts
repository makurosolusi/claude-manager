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
/**
 * The finished answer a chat ends with: the last thing said (`live`, else the transcript), when it is Claude's, in words, and nothing
 * runs. `mark` names it by its text: the same answer has another id live than in the transcript.
 */
export function answerFor(live: readonly Said[], earlier: readonly Said[], running: boolean): { id: string; mark: string } | null {
  const last = live.at(-1) ?? earlier.at(-1);
  const text = last?.text.trim();
  return !running && last?.role === "assistant" && text ? { id: last.id, mark: `${text.length}-${fnv1a32(text).toString(36)}` } : null;
}
