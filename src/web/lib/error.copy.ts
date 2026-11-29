const TRAILING = /[.!\s]+$/;

/** "<reason>. Try again." with any trailing punctuation of the reason normalised. */
export const tryAgain = (reason: string): string => (reason.replace(TRAILING, "") ? `${reason.replace(TRAILING, "")}. Try again.` : "Try again.");

/** The one error format: "Couldn't <verb>. <reason>. Try again." */
export const couldnt = (what: string, reason: string): string => `Couldn't ${what}. ${tryAgain(reason)}`;
