// Whether spoken words are sent, held back on the screen, or dropped (T-2469). Pure, so every rule is tested without a microphone.

export type Voice = "his" | "other" | "agent" | "sound" | "unsure";
/** busy: another order or another device's turn stood in the way; late: the helper was too slow or missing. */
export type Judged = "pass" | "hold" | "late" | "busy" | "none";

/** The order of these lines is the rule: the first that matches wins. */
export function gateOf(i: { pressed: boolean; voice: Voice; judged: Judged; named: boolean; other: boolean }): "send" | "hold" | "drop" {
  if (i.pressed) return "send";
  if (i.voice === "agent" || i.voice === "sound") return "drop";
  if (i.voice === "other") return "hold";
  if (i.named) return "send";
  if (i.judged === "hold" || i.judged === "busy") return "hold";
  // Nobody judged these words: hold them only when someone else was heard nearby.
  if (i.judged === "late" || i.judged === "none") return i.other ? "hold" : "send";
  return "send";
}

// Speech to text spells and punctuates as it likes, so none of that may decide anything.
const wordsOf = (text: string): string[] => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const TITLES = new Set(["manager", "manajer", "menejer"]);

/** A name in the middle is talk about the manager, not to it. The job title counts only first: "dia itu manager" is a friend. */
export function callsName(text: string, name: string | null): boolean {
  const said = wordsOf(text);
  if (TITLES.has(said[0] ?? "")) return true;
  const own = wordsOf(name ?? "");
  if (!own.length || own.length > said.length) return false;
  const at = (from: number) => own.every((w, i) => said[from + i] === w);
  return at(0) || at(said.length - own.length);
}

const LEAD = /^(?:(?:iya|ya|yes|oke|ok|itu|yang tadi|yang itu)(?: |$))+/;
const SEND_IT = new Set(["kirim", "kirim saja", "kirim aja", "kirimkan", "buat kamu", "untuk kamu", "send", "send it", "for you", "that was for you"]);

/** Only the whole sentence: "kirim laporannya ke bos" is an order of its own. */
export function sendsIt(text: string): boolean {
  return SEND_IT.has(wordsOf(text).join(" ").replace(LEAD, ""));
}

/** Below this many words one wrong word changes the meaning, so they must be equal. */
const FUZZY_MIN_WORDS = 3;
const SHARED_MIN = 0.8;

/** The same words in the same order; text without a word is the same as nothing. */
function equalWords(a: string, b: string): boolean {
  const x = wordsOf(a);
  return x.length > 0 && x.join(" ") === wordsOf(b).join(" ");
}

/** Whether he said the same thing again, allowing for a word heard differently. The share is of the longer sentence, so a short
 *  one inside a long one is not the same. That word may also be a "jangan" or another name: never send or drop one for the other. */
export function sameWords(a: string, b: string): boolean {
  if (equalWords(a, b)) return true;
  const x = wordsOf(a), y = wordsOf(b);
  if (x.length < FUZZY_MIN_WORDS || y.length < FUZZY_MIN_WORDS) return false;
  const left = [...y];
  let shared = 0;
  for (const w of x) {
    const i = left.indexOf(w);
    if (i < 0) continue;
    left.splice(i, 1);
    shared++;
  }
  return shared >= SHARED_MIN * Math.max(x.length, y.length);
}

/** Whether `text` needs no verdict because of the `held` words: he says to send them, or says them again, maybe corrected. A word or
 *  two is said again by chance ("halo"), so that is judged instead. */
export const asksToSend = (text: string, held: string): boolean =>
  sendsIt(text) || (wordsOf(text).length >= FUZZY_MIN_WORDS && sameWords(text, held));

/** Whether nothing of `text` is lost when only the `held` words are kept or sent. */
export const addsNothing = (text: string, held: string): boolean => sendsIt(text) || equalWords(text, held);
