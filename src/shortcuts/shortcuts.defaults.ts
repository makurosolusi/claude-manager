// The table of the page-wide keys and how the user's choices are read over it. The web page (src/web/lib/shortcuts.keys.ts) and the host
// both read it, so it imports no React and no server file.
import { formatChord, parseChord, signOf, type Chord } from "./shortcuts.chord.ts";

/** In table order: of two actions with the same key, the first one hears it. */
export const DEFAULTS = {
  dictate: { code: "KeyV", alt: true },
  conversation: { code: "KeyV", alt: true, shift: true },
  endConversation: { code: "KeyE", alt: true, shift: true },
  replies: { code: "KeyS", alt: true, shift: true },
  wake: { code: "KeyH", alt: true, shift: true },
  search: { code: "KeyK", mod: true },
  newChat: { code: "KeyO", mod: true, shift: true },
  findProject: { code: "KeyP", mod: true },
  nextNeeds: { code: "KeyN", alt: true },
  files: { code: "KeyB", mod: true },
  notes: { code: "KeyN", alt: true, shift: true },
  reminders: { code: "KeyR", alt: true, shift: true },
  jobs: { code: "KeyJ", alt: true, shift: true },
  messages: { code: "KeyC", alt: true, shift: true },
  working: { code: "KeyW", alt: true, shift: true },
  settings: { code: "Comma", mod: true },
  screenshot: { code: "KeyS", mod: true, shift: true },
  openFolder: { code: "KeyO", mod: true },
  chats: { code: "KeyH", alt: true },
  rail: { code: "KeyL", alt: true },
  collapse: { code: "Backslash", mod: true, shift: true },
  menu: { code: "Backslash", mod: true },
  minimize: { code: "KeyM", alt: true },
  speech: { code: "KeyP", alt: true, shift: true },
  approval: { code: "KeyA", alt: true, shift: true },
  box: { code: "KeyM", alt: true, shift: true },
  question: { code: "KeyQ", alt: true, shift: true },
  attach: { code: "KeyU", alt: true, shift: true },
} as const satisfies Record<string, Chord>;
export type ActionId = keyof typeof DEFAULTS;
export const ACTION_IDS = Object.keys(DEFAULTS) as ActionId[];

/** Keys the browser or text editing owns with Cmd/Ctrl, with Cmd/Ctrl+Shift (they never reach the page), with Alt (menus, word moves) and with Alt+Shift (Edge). */
const TAKEN = { mod: "wtqcvxaznrlf", modShift: "ntw", alt: "def", altShift: "bit" };
/** Why no action can have this key; null when one can. */
export function unusable(c: Chord): "bare" | "browser" | null {
  if (!c.mod && !c.alt) return "bare";
  if (c.mod && c.alt) return "browser"; // AltGr on Windows
  // Cmd/Ctrl with a digit is a browser tab, Alt with one types a character on a Mac; the page's own 1–9 rows use both.
  if (!c.shift && /^Digit[1-9]$/.test(c.code)) return "browser";
  const letters = c.alt ? (c.shift ? TAKEN.altShift : TAKEN.alt) : c.shift ? TAKEN.modShift : TAKEN.mod;
  return c.code.startsWith("Key") && letters.includes(signOf(c.code)!) ? "browser" : null;
}

/** One "action=chord" of the setting, or null when it names no action or no key an action can have. */
export function readChoice(entry: string): [ActionId, Chord] | null {
  const at = entry.indexOf("=");
  const id = entry.slice(0, Math.max(at, 0)).trim(), chord = parseChord(entry.slice(at + 1));
  return Object.hasOwn(DEFAULTS, id) && chord && !unusable(chord) ? [id as ActionId, chord] : null;
}

export type Choices = ReadonlyMap<ActionId, Chord>;
/** The user's choices: an entry that cannot be read is skipped, and the last one for an action wins. */
export const readChoices = (entries: readonly string[]): Choices => new Map(entries.flatMap((e) => { const c = readChoice(e); return c ? [c] : []; }));

export const chordIn = (chosen: Choices, id: ActionId): Chord => chosen.get(id) ?? DEFAULTS[id];
export const sameKey = (a: Chord, b: Chord): boolean => formatChord(a) === formatChord(b);
/** The action a key belongs to: the first in table order that has it. */
export const ownerIn = (chosen: Choices, chord: Chord): ActionId | null => ACTION_IDS.find((id) => sameKey(chordIn(chosen, id), chord)) ?? null;
/** The key an action is heard by; null when an earlier action has the same one. */
export const liveIn = (chosen: Choices, id: ActionId): Chord | null => (ownerIn(chosen, chordIn(chosen, id)) === id ? chordIn(chosen, id) : null);

/** The actions heard while another app is in front. */
export const OUTSIDE_ACTIONS = ["dictate", "conversation", "endConversation", "replies"] as const;
export type OutsideAction = (typeof OUTSIDE_ACTIONS)[number];
export interface OutsideKey { id: OutsideAction; code: string; mods: ("ctrl" | "alt" | "shift" | "cmd")[] }

/** The key heard outside the page: the user's own key plus Control. */
export function outsideKey(chord: Chord): Omit<OutsideKey, "id"> {
  const mods: OutsideKey["mods"] = ["ctrl"];
  if (chord.alt) mods.push("alt");
  if (chord.shift) mods.push("shift");
  if (chord.mod) mods.push("cmd");
  return { code: chord.code, mods };
}

/** The outside keys for these entries of the setting, in the order of `OUTSIDE_ACTIONS`; an action the page does not hear is left out. */
export function outsideKeys(entries: readonly string[]): OutsideKey[] {
  const chosen = readChoices(entries);
  return OUTSIDE_ACTIONS.flatMap((id) => {
    const chord = liveIn(chosen, id);
    return chord ? [{ id, ...outsideKey(chord) }] : [];
  });
}
