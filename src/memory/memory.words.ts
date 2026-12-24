// How memory search reads words, of a question and of a text: case and accents ignored, a word matches the start of a word.

import { searchWords } from "../search/search.types.ts";

/** Longest text a result carries. */
export const TEXT_MAX = 400;
/** Words of one wording that are looked for. */
const WORDS_MAX = 16;
/** Characters shown before the first matched word. */
const LEAD = 80;

/** Words of questions and grammar in both languages: they say nothing about what is asked for. */
const COMMON = new Set([
  // Indonesian
  "ada", "adalah", "agar", "akan", "aku", "anda", "apa", "apakah", "atau", "bagaimana", "bagi", "bahwa", "belum", "berapa", "bisa", "boleh", "buat",
  "cara", "dalam", "dan", "dari", "dengan", "di", "dulu", "gimana", "harus", "ini", "itu", "jadi", "jika", "juga", "kalau", "kami", "kamu", "kapan",
  "karena", "ke", "kenapa", "kita", "lagi", "mana", "masih", "mengapa", "oleh", "pada", "pakai", "saat", "saja", "sama", "saya", "siapa", "soal",
  "sudah", "tentang", "tidak", "tolong", "untuk", "waktu", "yang",
  // English
  "about", "an", "and", "any", "are", "as", "at", "be", "been", "but", "by", "can", "could", "did", "do", "does", "for", "from", "had", "has", "have",
  "how", "if", "in", "is", "it", "its", "me", "my", "no", "not", "of", "on", "or", "our", "should", "so", "that", "the", "their", "them", "then",
  "there", "these", "they", "this", "to", "us", "was", "we", "were", "what", "when", "where", "which", "who", "why", "will", "with", "would", "you", "your",
]);

export const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The words of a question worth looking for; a question of only common words keeps them all. */
export function queryWords(q: string): string[] {
  const all = [...new Set(searchWords(fold(q)))];
  const telling = all.filter((w) => !COMMON.has(w));
  return (telling.length ? telling : all).slice(0, WORDS_MAX);
}

export const tokensOf = (text: string): string[] => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];

const PREFIXES = /^(?:meng|meny|mem|men|me|peng|peny|pem|pen|pe|ber|ter|di)(?=\p{L}{4})/u;
const SUFFIXES = /(?<=\p{L}{4})(?:kan|nya|an)$/u;
/** A word without its Indonesian affixes: "dibatasi" and "batas", "dicadangkan" and "cadangan" share a stem. */
export const stem = (w: string): string => w.replace(PREFIXES, "").replace(SUFFIXES, "");

/** Which of the (folded) words start a word of the text, as written or both without their affixes. */
export function matched(tokens: readonly string[], words: readonly string[]): string[] {
  const stems = tokens.map(stem);
  return words.filter((w) => {
    const root = stem(w);
    return tokens.some((t) => t.startsWith(w)) || (root.length >= 4 && stems.some((s) => s.startsWith(root)));
  });
}

/** How much of a wording a text holds: 1 for all words; squared, so one word of several says little. */
export const held = (tokens: readonly string[], words: readonly string[]): number => (matched(tokens, words).length / words.length) ** 2;

/** How much a word found in `found` of `of` items says: the rarer, the more. */
export const rarity = (of: number, found: number): number => Math.log(1 + of / Math.max(1, found));

/** BM25's textbook values: K1, how fast further weight stops counting; B, how much of the length is held against a text. */
const K1 = 1.2;
const B = 0.75;

/** A long text holds many words by chance: what its words say counts less the longer it is than the average. 1 at the average. */
export const lengthWeight = (length: number, average: number): number => (K1 + 1) / (1 + K1 * (1 - B + (B * length) / Math.max(1, average)));

/** At most TEXT_MAX characters of `text` as one line, from where most of the words stand together. */
export function around(text: string, words: readonly string[]): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= TEXT_MAX) return line;
  // Lower case only: unlike `fold`, it keeps the places of the letters.
  const low = line.toLowerCase();
  const places = words.map((w) => low.indexOf(w)).filter((at) => at >= 0);
  const held = (from: number) => words.filter((w) => low.slice(from, from + TEXT_MAX).includes(w)).length;
  const starts = places.map((at) => Math.max(0, Math.min(at - LEAD, line.length - TEXT_MAX)));
  const from = starts.sort((a, b) => held(b) - held(a) || a - b)[0] ?? 0;
  const cut = line.slice(from, from + TEXT_MAX - 2);
  return `${from ? "…" : ""}${cut}${from + cut.length < line.length ? "…" : ""}`;
}
