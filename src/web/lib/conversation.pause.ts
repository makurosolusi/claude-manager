// Pausing the conversation by voice (T-833): "manager jeda" stops listening without ending the talk, "manager lanjut" starts it again.
// A phrase counts only in a short turn (at most PAUSE.MAX_WORDS words), at its start or end, so a real message that mentions pausing is
// still sent. The word "manager" is often written down wrong, so its common mis-hearings count too.

export const PAUSE = {
  /** A turn longer than this is never a pause or resume phrase. */
  MAX_WORDS: 6,
  /** While paused only clips with at most this much speech are written down; longer speech is dropped unheard. */
  MAX_CLIP_MS: 4000,
} as const;

export const PAUSE_SAY = {
  label: "Paused — say “manager lanjut”",
  resume: "Resume",
  resumeTip: "Listen again (or say “manager lanjut”)",
} as const;

/** "manager" and how speech-to-text tends to write it (after accents are dropped: "mänager" is "manager"). */
const MANAGER = new Set(["manager", "menejer", "manajer", "manejer", "menajer", "maneger", "menager"]);
const PAUSE_PHRASES = [
  "jangan dengarkan", "jangan dengar", "jangan mendengarkan", "jeda", "jeda dulu", "tunggu", "tunggu dulu", "tunggu sebentar", "stop dengar",
  "stop mendengarkan", "diam dulu", "stop listening", "pause", "hold on",
];
const RESUME_PHRASES = ["lanjut", "lanjutkan", "dengarkan", "dengarkan lagi", "kembali", "resume", "listen", "listen again", "continue"];

/** Lowercase words without accents or punctuation. */
function wordsOf(text: string): string[] {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** True when `text` is short and starts or ends with "manager" followed by one of `phrases`. */
function says(text: string, phrases: readonly string[]): boolean {
  const w = wordsOf(text);
  if (w.length < 2 || w.length > PAUSE.MAX_WORDS) return false;
  return phrases.some((p) => {
    const n = p.split(" ").length + 1;
    const at = (i: number) => i >= 0 && MANAGER.has(w[i]!) && w.slice(i + 1, i + n).join(" ") === p;
    return at(0) || at(w.length - n); // "manager jeda dulu ya", "oke manager jeda"
  });
}

/** The owner asked the conversation to stop listening for now. */
export const pauseWords = (text: string): boolean => says(text, PAUSE_PHRASES);
/** The owner asked a paused conversation to listen again. A pause phrase is never a resume ("manager jangan dengarkan"). */
export const resumeWords = (text: string): boolean => !pauseWords(text) && says(text, RESUME_PHRASES);
