// Did the realtime model say exactly the manager's words? Its own transcript is compared word by word; anything else is not
// for the owner's ears outside the trial. Strict on purpose: "3" read as "tiga" is a miss, a dropped "belum" can never pass.

/** Why a reading doesn't count: other words, audio too long for the text, no audio, or an answer the provider cut short. */
export type ReadFault = "words" | "long" | "silent" | "cut";

/** The longest audio a text may take: this much plus so much per character. */
const AUDIO_BASE_S = 2;
const AUDIO_S_PER_CHAR = 0.12;

/** A minus before a number, percent, currency and + = < >: they change what a sentence says, so they count as words. */
const WORD = /(?<![\p{L}\p{N}])-(?=\p{N})|[%\p{Sc}+=<>]|[\p{L}\p{M}\p{N}]+/gu;
const wordsOf = (text: string): string[] =>
  text.normalize("NFKC").toLowerCase()
    .replaceAll("−", "-") // the typographic minus
    .replace(/(?<=\p{L})['’](?=\p{L})/gu, "")
    .match(WORD) ?? [];

/** Exactly the same words in the same order; case and punctuation don't count. Text without words never matches. */
export function sameWords(text: string, transcript: string): boolean {
  const [want, got] = [wordsOf(text), wordsOf(transcript)];
  return want.length > 0 && want.length === got.length && want.every((w, i) => w === got[i]);
}

/** What is wrong with a finished reading, or null. */
export function readFault(text: string, r: { transcript: string; seconds: number; completed: boolean }): ReadFault | null {
  if (!r.completed) return "cut";
  if (!sameWords(text, r.transcript)) return "words";
  if (r.seconds <= 0) return "silent";
  return r.seconds > AUDIO_BASE_S + AUDIO_S_PER_CHAR * text.length ? "long" : null;
}
