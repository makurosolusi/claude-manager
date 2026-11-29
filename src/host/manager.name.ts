// Control characters (C0, DEL) and bidi overrides/isolates: they can hide or reorder text in a name shown in lists and logs.
const UNSAFE = /[\u0000-\u001F\u007F‪-‮⁦-⁩]/g;

/** A display name without control or bidi override characters, trimmed; may be empty (the caller rejects that). */
export const cleanManagerName = (name: string): string => name.replace(UNSAFE, "").trim();
