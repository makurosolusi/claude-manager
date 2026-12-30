// One key press written as plain data and as text ("Alt+Shift+KeyN"). Keys go by their code name, never by the sign on them: the
// settings API hides a value that holds "/" or "\" (it could be a path).

/** `mod` is Cmd on a Mac and Ctrl elsewhere. */
export interface Chord { code: string; mod?: boolean; alt?: boolean; shift?: boolean }

const SIGNS: Readonly<Record<string, string>> = {
  Backslash: "\\", Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=", Backquote: "`",
};

/** What the key types on a US keyboard, a letter in lower case; null for a key that cannot be a shortcut. */
export function signOf(code: string): string | null {
  const plain = /^(?:Key([A-Z])|Digit(\d))$/.exec(code);
  if (plain) return (plain[1] ?? plain[2])!.toLowerCase();
  return Object.hasOwn(SIGNS, code) ? SIGNS[code]! : null;
}

const MODS: Readonly<Record<string, "mod" | "alt" | "shift">> = { Mod: "mod", Alt: "alt", Shift: "shift" };

/** Reads "Mod+Shift+KeyO"; null when it is not one key with modifiers before it, each at most once. */
export function parseChord(text: string): Chord | null {
  const parts = text.trim().split("+");
  const code = parts.pop()!;
  if (signOf(code) === null) return null;
  const chord: Chord = { code };
  for (const part of parts) {
    const mod = Object.hasOwn(MODS, part) ? MODS[part]! : null;
    if (!mod || chord[mod]) return null;
    chord[mod] = true;
  }
  return chord;
}

/** The one spelling of a chord, so two are the same key when their texts are. */
export const formatChord = (c: Chord): string => [c.mod && "Mod", c.alt && "Alt", c.shift && "Shift", c.code].filter(Boolean).join("+");
