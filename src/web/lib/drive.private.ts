// What is private or secret on the page, for the guard (drive.guard.ts) and for what only reads the page (drive.read.ts, companion.focus.ts).
// Apart from the guard: that needs every setting, which the page's first load does not carry.

/** One element in the chain, the target first, then its parents up to the root. */
export type GuardNode = {
  tag: string; role?: string | null; drive?: string | null; id?: string | null; variant?: string | null; type?: string | null;
  /** The field's name and autocomplete attributes (the target only), for the type guard. */
  name?: string | null; autocomplete?: string | null;
};

/** `data-drive` of a region no manager may see at all, not even its labels (the chat between people); "owner" is seen but not clicked. */
export const PRIVATE_DRIVE = "private";
export const PRIVATE_SELECTOR = `[data-drive="${PRIVATE_DRIVE}"]`;

/** A field that holds a secret by its label, name, id or autocomplete, in English or Indonesian (an id joins its words: "kata_sandi"). */
export const SECRET_FIELD = /key|token|secret|password|passwd|passphrase|one-time-code|kunci|rahasia|sandi(?!ng|wara)|kode[ _-]?(?:otp|pin|verifikasi|akses|masuk)|\botp\b|^pin$/i;
