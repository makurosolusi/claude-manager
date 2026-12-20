import { UNVERIFIED_RE } from "../verify/verify.types.ts";

// Turns the machine tokens our own system forces into a manager's reply into plain words, for what the owner sees (web chat,
// Telegram). Display only: the stored text keeps the literal marker the verify gate reads. Nothing else is touched.

export type PlainLang = "id" | "en";

const NOTE: Record<PlainLang, string> = { id: "(belum dicek ulang)", en: "(not double-checked yet)" };
const ID_HINT = /\b(yang|dan|sudah|belum|tidak|untuk|dengan|ini|itu|saya|kamu|bisa)\b/i;
/** A whole line that is only a verify label ("[verify r-…]" with its details). */
const VERIFY_LINE_RE = /^[ \t]*\[verify r-[0-9a-z]{4,40}\b[^\]\n]*\][ \t]*(?:\n|$)/gim;
/** A bare report id: "r-" plus 6 or more hex digits, with the space before it (and a wrapping bracket pair). */
const BARE_ID_RE = /[ \t]*\(?\br-[0-9a-f]{6,40}\b\)?/gi;

/** The language of `text`: Indonesian when it holds a common Indonesian word, else English. */
export const plainLang = (text: string): PlainLang => (ID_HINT.test(text) ? "id" : "en");

/** `[unverified r-…]` becomes "(not double-checked yet)", lone `[verify r-…]` lines and bare `r-…` ids are dropped. */
export function plainMarkers(text: string, lang: PlainLang = plainLang(text)): string {
  if (!text.includes("r-")) return text;
  return text.replace(UNVERIFIED_RE, NOTE[lang]).replace(VERIFY_LINE_RE, "").replace(BARE_ID_RE, "");
}
