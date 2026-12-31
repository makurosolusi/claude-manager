import { words } from "../../lang/lang.ts";

const TRAILING = /[.!\s]+$/;

/** The reason as a sentence of its own, without its end mark. A path, a code or a quoted name keeps its spelling. */
function sentence(reason: string): string {
  const r = reason.replace(TRAILING, "");
  const [first = ""] = r.split(/\s/, 1);
  return /^\p{Ll}/u.test(first) && !/[\d./\\_]/.test(first) ? r[0]!.toUpperCase() + r.slice(1) : r;
}

/** "<Reason>. Try again." with any trailing punctuation of the reason normalised. */
export const tryAgain = (reason: string): string => (sentence(reason) ? `${sentence(reason)}. Try again.` : "Try again.");

/** The one error format: "Couldn't <verb>. <reason>. Try again." */
export const couldnt = (what: string, reason: string): string => `Couldn't ${what}. ${tryAgain(reason)}`;

/** The same sentence in the page's language, for a `what` from the caller's own word table. */
export const COULDNT = words(couldnt, (what, why) => {
  const reason = sentence(why);
  return `Tidak bisa ${what}. ${reason ? `${reason}. ` : ""}Coba lagi.`;
});
