// Full stops that end a word, not a sentence: shared by the chunker (voice.chunks.ts) and the engine's pieces (local.tts.ts).

/** Words whose full stop does not end a sentence. */
const ABBREVIATIONS: ReadonlySet<string> = new Set(["dll", "dsb", "dst", "dkk", "yg", "tsb", "hlm", "no", "vs", "etc", "dr", "mr", "mrs", "ms", "mis", "spt", "sbb", "dg", "pt", "cv", "jl"]);

/** Where the sentence that ends at `end` starts matters for abbreviations: the word right before the mark. */
export function isAbbreviation(text: string, markAt: number): boolean {
  const word = /([\p{L}.]+)$/u.exec(text.slice(0, markAt))?.[1]?.toLowerCase().replace(/^\.+/, "");
  return word !== undefined && ABBREVIATIONS.has(word);
}
