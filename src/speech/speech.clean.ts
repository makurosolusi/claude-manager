// Cleaning a transcript (T-882): Whisper-type models invent words on the silence or noise at a clip's edges ("Terima kasih.",
// "Thank you.", "um", "*sateng*"). One place, called by speech.listen for every transcript (dashboard mic, conversation, Telegram).

/** A lone thanks is kept only when the clip held at least this much speech (the owner may really say thanks). */
export const THANKS_MIN_SPEECH_MS = 600;

/** Noise tags anywhere: *sateng*, [Music], (applause), 【音楽】 and music notes. */
const TAGS = /\*[^*\n]*\*|\[[^\]\n]*\]|\([^)\n]*\)|【[^】\n]*】|[♪♫♬🎵🎶]+/gu;
/** Sounds, never words: dropped at the edges even when nothing else is left. */
const FILLERS = ["um", "umm", "uh", "uhm", "eh", "em", "emm", "hmm", "hm", "mm"];
/** The sign-offs that are a thanks. */
const THANKS_SIGNOFFS = ["terima kasih (?:sudah|telah) (?:menonton|menyaksikan)", "thanks for watching", "thank you for watching"];
/** Whisper's sign-offs on silence: dropped at the edges even when nothing else is left. */
const SIGNOFFS = [
  ...THANKS_SIGNOFFS, "please subscribe",
  "sampai jumpa(?: lagi| di video (?:berikutnya|selanjutnya))?", "(?:subtitles?|sub) (?:by|oleh)(?: [\\p{L}\\p{N} ]*)?",
];
/** Thanks: dropped at an edge of other words; alone, kept after enough speech. */
export const THANKS = ["terima kasih(?: banyak)?", "terimakasih", "makasih", "thank you(?: very much)?", "thanks"];
/** Short answers: dropped at an edge of other words, kept alone (the owner answering "Ya." to a question). */
const ANSWERS = ["oke", "okay", "ok", "ya", "iya"];

const whole = (alts: string[]) => new RegExp(`^(?:${alts.join("|")})(?: (?:${alts.join("|")}))*$`, "u");
const EDGE = whole([...SIGNOFFS, ...THANKS, ...ANSWERS, ...FILLERS]);
const ALONE_WITH_THANKS = whole([...THANKS, ...ANSWERS]);
const ALONE = whole(ANSWERS);
const LONE_THANKS = whole([...THANKS, ...THANKS_SIGNOFFS]); // not a bare "terima": it answers "Terima atau tolak?"
const LEAD_FILLER = new RegExp(`^(?:${FILLERS.join("|")})(?![\\p{L}\\p{N}])[\\s,.…-]*`, "iu");
const TAIL_FILLER = new RegExp(`(?<![\\p{L}\\p{N}])[\\s,…-]*(?:${FILLERS.join("|")})[\\s,.…-]*$`, "iu");

/** Lower case, letters, digits and single spaces only. */
const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/** Nothing but thanks, or thanks with short answers ("Terima kasih ya."): what a recogniser also writes for a tone. */
export function onlyThanks(text: string): boolean {
  const said = bare(text);
  return ALONE_WITH_THANKS.test(said) && !ALONE.test(said);
}

/** Nothing but a thanks, no short answer beside it: what a recogniser writes for a sound it did not understand. */
export const loneThanks = (text: string): boolean => LONE_THANKS.test(bare(text));

/** Sentences and Whisper's segments (it joins them with two spaces). */
const segmentsOf = (text: string): string[] => text.split(/(?<=[.!?…])\s+|\s{2,}/u).map((s) => s.trim()).filter((s) => bare(s));

/** Drops consecutive repeats ("Terima kasih. Terima kasih."). */
const dedupe = (segs: string[]) => segs.filter((s, i) => i === 0 || bare(s) !== bare(segs[i - 1]!));

/**
 * The transcript without noise tags and invented edge words; "" when nothing the owner said is left (no message).
 * `speechMs`: how long the clip's speech lasted (unknown: a lone thanks is kept).
 * `keepEdges`: for a part of a longer recording, where "Ya." at an edge is an answer: next to other words every word is kept.
 */
export function cleanTranscript(text: string, opts: { speechMs?: number | null; keepEdges?: boolean } = {}): string {
  const segs = segmentsOf(text.replace(TAGS, "  "));
  let from = 0;
  let to = segs.length;
  const edge = (i: number) => EDGE.test(bare(segs[i]!));
  if (opts.keepEdges && !segs.every((_, i) => edge(i))) return segs.join(" ");
  while (from < to && (edge(from) || (from + 1 < to && bare(segs[from]!) === bare(segs[from + 1]!)))) from++;
  while (to > from && (edge(to - 1) || (to - 1 > from && bare(segs[to - 1]!) === bare(segs[to - 2]!)))) to--;
  const kept = segs.slice(from, to);
  if (kept.length) {
    kept[0] = kept[0]!.replace(LEAD_FILLER, "") || kept[0]!;
    kept[kept.length - 1] = kept[kept.length - 1]!.replace(TAIL_FILLER, "") || kept[kept.length - 1]!;
    return kept.join(" ").trim();
  }
  // Only edge words were heard: a short answer stays, a thanks after enough speech too; sounds and sign-offs never.
  const thanksOk = opts.speechMs == null || opts.speechMs >= THANKS_MIN_SPEECH_MS;
  const alone = thanksOk ? ALONE_WITH_THANKS : ALONE;
  return dedupe(segs.filter((s) => alone.test(bare(s)))).join(" ");
}
