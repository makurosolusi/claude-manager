// Pausing the conversation by voice (T-833, T-882): "manager jeda" stops listening without ending the talk, "manager lanjut" starts it again.
// A phrase counts only in a short turn (at most PAUSE.MAX_WORDS words) that, once fillers, thanks and noise tags are dropped, holds "manager" and
// the phrase (either order) with next to nothing else, so a real message that mentions pausing is still sent. The word "manager" is often
// written down wrong, so its common mis-hearings count too.

export const PAUSE = {
  /** A turn longer than this is never a pause or resume phrase. */
  MAX_WORDS: 12,
  /** While paused only clips with at most this much speech are written down; longer speech is dropped unheard. */
  MAX_CLIP_MS: 4000,
} as const;

export const PAUSE_SAY = {
  label: "Paused — say “manager lanjut”",
  resume: "Resume",
  resumeTip: "Listen again (or say “manager lanjut”)",
} as const;

/** "manager" and how speech-to-text tends to write it (after accents are dropped: "mänager" is "manager"). */
export const MANAGER: ReadonlySet<string> = new Set(["manager", "managers", "menejer", "manajer", "manejer", "menajer", "maneger", "menager"]);
const PAUSE_PHRASES = [
  "jangan dengarkan", "jangan dengar", "jangan mendengarkan", "jangan mendengar", "berhenti mendengarkan", "berhenti mendengar", "berhenti dengarkan",
  "berhenti dengar", "stop dengar", "stop mendengarkan", "stop mendengar", "stop listening", "jeda", "tunggu", "diam", "pause", "hold on",
];
const RESUME_PHRASES = ["lanjut", "lanjutkan", "dengarkan", "dengarkan lagi", "kembali", "resume", "listen", "listen again", "continue"];
/** Hesitations, acknowledgements and polite words around a command; they never count as content. */
const FILLERS = new Set([
  "um", "umm", "uh", "eh", "em", "oh", "ah", "hmm", "hm", "mm", "oke", "ok", "okay", "ya", "yah", "yes", "terima", "kasih", "makasih", "thanks",
  "thank", "you", "tolong", "please", "dulu", "sebentar", "bentar", "sudah", "deh", "dong", "nih", "ini",
]);
/** Words allowed besides the name and the phrase before a turn is a message rather than a command. */
const MAX_LEFTOVER = 1;

/** Lowercase words without noise tags ("*batuk*", "[music]"), accents or punctuation. */
function wordsOf(text: string): string[] {
  const plain = text.replace(/\*[^*]*\*|\[[^\]]*\]|\([^)]*\)/g, " ");
  return plain.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** True when `text` is short and, past fillers, holds "manager" and one of `phrases` (either order, anywhere) with next to nothing else. */
function says(text: string, phrases: readonly string[]): boolean {
  const raw = wordsOf(text);
  if (raw.length < 2 || raw.length > PAUSE.MAX_WORDS) return false;
  const w = raw.filter((x) => !FILLERS.has(x));
  const m = w.findIndex((x) => MANAGER.has(x));
  if (m < 0) return false;
  const rest = [...w.slice(0, m), ...w.slice(m + 1)];
  return phrases.some((p) => {
    const parts = p.split(" ");
    for (let i = 0; i + parts.length <= rest.length; i++) {
      if (rest.slice(i, i + parts.length).join(" ") === p) return rest.length - parts.length <= MAX_LEFTOVER;
    }
    return false;
  });
}

/** The owner asked the conversation to stop listening for now. */
export const pauseWords = (text: string): boolean => says(text, PAUSE_PHRASES);
/** The owner asked a paused conversation to listen again. A pause phrase is never a resume ("manager jangan dengarkan"). */
export const resumeWords = (text: string): boolean => !pauseWords(text) && says(text, RESUME_PHRASES);
