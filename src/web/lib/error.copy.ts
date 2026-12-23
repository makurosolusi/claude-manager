import { words } from "../../lang/lang.ts";

const TRAILING = /[.!\s]+$/;

/** "<reason>. Try again." with any trailing punctuation of the reason normalised. */
export const tryAgain = (reason: string): string => (reason.replace(TRAILING, "") ? `${reason.replace(TRAILING, "")}. Try again.` : "Try again.");

/** The one error format: "Couldn't <verb>. <reason>. Try again." */
export const couldnt = (what: string, reason: string): string => `Couldn't ${what}. ${tryAgain(reason)}`;

/** The same sentence in the page's language, for a `what` from the caller's own word table. */
export const COULDNT = words(couldnt, (what, why) => {
  const reason = why.replace(TRAILING, "");
  return `Tidak bisa ${what}. ${reason ? `${reason}. ` : ""}Coba lagi.`;
});
