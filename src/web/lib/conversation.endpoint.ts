import { CONV } from "@/lib/conversation.vad.ts";

// When the owner's turn may end (T-827): a pause after words that end on "?", "!" or a closing word ("ya", "thanks", "itu saja") sends
// sooner (CONV.QUICK_SILENCE_MS); anything else, or no fresh live words, waits the full CONV.END_SILENCE_MS. A full stop means nothing:
// the Whisper preview puts one after almost every partial transcript, and being cut off mid-thought is worse than waiting.

/** Words a sentence does not end on: the owner is still going. */
const OPEN_WORDS = new Set([
  "dan", "lalu", "terus", "trus", "yang", "untuk", "buat", "karena", "soalnya", "tapi", "tetapi", "kalau", "kalo", "atau", "jadi", "dengan", "sama",
  "di", "ke", "dari", "eh", "em", "emm", "hmm", "hm", "anu",
  "and", "then", "but", "so", "to", "because", "the", "a", "an", "of", "with", "or", "if", "for", "in", "on", "at", "my", "is", "are",
  "uh", "um", "umm", "er", "erm",
]);
/** Closing words and phrases: an utterance ending on one is done ("tolong ya" ends on "ya"). */
const CLOSE_PHRASES = [
  "ya", "kan", "dong", "sudah", "udah", "oke", "ok", "siap", "makasih", "terima kasih", "itu saja", "gitu aja", "selesai", "thanks", "please",
];

const wordsOf = (text: string): string[] => text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** True when the live words so far read as a finished utterance: a closing "?" or "!" or a closing word, never a connector or filler
 *  last. Lowercase-insensitive; a trailing ".", "…" or "," is ignored. */
export function looksComplete(text: string): boolean {
  const t = text.trim().replace(/[.,…\s]+$/u, "");
  const words = wordsOf(t);
  const last = words.at(-1);
  if (!last || OPEN_WORDS.has(last)) return false;
  if (/[?!]$/.test(t)) return true;
  const tail = ` ${words.join(" ")}`;
  return CLOSE_PHRASES.some((p) => tail.endsWith(` ${p}`));
}

/** Commands that still need their object: "buka" alone is not an order yet. */
const NEEDS_OBJECT = new Set([
  "tolong", "coba", "buka", "klik", "tekan", "ketik", "cari", "pilih", "isi", "cek", "buatkan", "tulis", "jelaskan",
  "open", "click", "press", "type", "search", "find", "select", "check", "make", "write", "show", "create",
]);

/** True when the words cannot be the end of a sentence (or there are none), so nothing may be asked about them yet. */
export function soundsOpen(text: string): boolean {
  const last = wordsOf(text).at(-1);
  return !last || OPEN_WORDS.has(last) || NEEDS_OBJECT.has(last);
}

/** The pause (ms) that ends the turn: short after complete live words that arrived no more than CONV.LIVE_STALE_MS before the speech
 *  ended (`speechEnd`, the last loud frame), else the full pause. `textAt` is when `text` arrived; null when no live words came. */
export function endSilenceOf(text: string, textAt: number | null, speechEnd: number): number {
  if (textAt === null || speechEnd - textAt > CONV.LIVE_STALE_MS) return CONV.END_SILENCE_MS;
  return looksComplete(text) ? CONV.QUICK_SILENCE_MS : CONV.END_SILENCE_MS;
}
