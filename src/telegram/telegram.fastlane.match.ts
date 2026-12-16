// The fast lane's matcher: is a whole owner message just a status question ("berapa persen", "status", "how is the progress")?
// The text is lowercased and stripped of punctuation and filler words first; a longer message, or one that asks for
// anything else ("status of the build is wrong, fix it"), is not a match and goes to the manager as usual.

/** A message of more words than this is never a plain status question. */
export const FASTLANE_MAX_WORDS = 6;

/** Words that add nothing to a status question ("status dong", "berapa persen sekarang ya"). */
const FILLER = new Set(["dong", "ya", "yah", "nih", "deh", "sih", "kak", "bos", "please", "pls", "tolong", "sekarang", "now", "nya", "lagi", "sudah", "udah", "the", "is", "are", "we", "total", "pengerjaannya", "pekerjaannya", "progressnya", "semuanya", "keseluruhan", "overall"]);

const THING = "(?:status|statusnya|progress|progres|progresnya|perkembangan|perkembangannya|persentase)";
const PATTERNS: readonly RegExp[] = [
  new RegExp(`^(?:kasih |minta |lihat |cek )?${THING}$`),
  new RegExp(`^(?:gimana|bagaimana|how|whats|what) ${THING}$`),
  /^(?:berapa|brp) persen(?: selesai| nya)?$/,
  /^(?:what|how many) percent(?: done| complete| finished)?$/,
  /^how far(?: along)?$/,
];

/** True when `text` is only a plain status question (an Indonesian or English short phrase). */
export function isStatusQuestion(text: string): boolean {
  const words = text.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (!words.length || words.length > FASTLANE_MAX_WORDS) return false;
  const core = words.filter((w) => !FILLER.has(w)).join(" ");
  return PATTERNS.some((re) => re.test(core));
}
