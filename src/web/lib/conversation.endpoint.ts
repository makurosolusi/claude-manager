import { CONV } from "@/lib/conversation.vad.ts";

// When the owner's turn may end (T-827): a pause after words that read as a finished sentence sends sooner (CONV.QUICK_SILENCE_MS); a pause
// after a connector or filler ("dan", "so", "em"), or with no fresh live words, waits the full CONV.END_SILENCE_MS. Indonesian and English.

/** Words a sentence does not end on: the owner is still going. */
const OPEN_WORDS = new Set([
  "dan", "lalu", "terus", "trus", "yang", "untuk", "buat", "karena", "soalnya", "tapi", "tetapi", "kalau", "kalo", "atau", "jadi", "dengan", "sama",
  "di", "ke", "dari", "eh", "em", "emm", "hmm", "hm", "anu",
  "and", "then", "but", "so", "to", "because", "the", "a", "an", "of", "with", "or", "if", "for", "in", "on", "at", "my", "is", "are",
  "uh", "um", "umm", "er", "erm",
]);
/** Closing words: a sentence ending on one is done even without a full stop. */
const CLOSE_WORDS = new Set([
  "ya", "kan", "dong", "deh", "sih", "kok", "sudah", "udah", "oke", "ok", "okay", "makasih", "terimakasih", "thanks", "thx", "please", "done",
]);
/** Words without punctuation that make a clause when the last one is not a connector. */
const CLAUSE_WORDS = 3;

const wordsOf = (text: string): string[] => text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** True when the live words so far read as a finished utterance (lowercase- and punctuation-insensitive, except a closing . ? !). */
export function looksComplete(text: string): boolean {
  const t = text.trim();
  const words = wordsOf(t);
  const last = words.at(-1);
  if (!last) return false;
  if (/(?:,|…|\.\.|-|—|:|;)$/.test(t)) return false; // trailing off: "and then...", "so,"
  if (OPEN_WORDS.has(last)) return false;
  if (/[.?!]$/.test(t)) return true;
  if (CLOSE_WORDS.has(last)) return true;
  return words.length >= CLAUSE_WORDS;
}

/** The pause (ms) that ends the turn: short after complete live words that arrived no more than CONV.LIVE_STALE_MS before the speech
 *  ended (`speechEnd`, the last loud frame), else the full pause. `textAt` is when `text` arrived; null when no live words came. */
export function endSilenceOf(text: string, textAt: number | null, speechEnd: number): number {
  if (textAt === null || speechEnd - textAt > CONV.LIVE_STALE_MS) return CONV.END_SILENCE_MS;
  return looksComplete(text) ? CONV.QUICK_SILENCE_MS : CONV.END_SILENCE_MS;
}
