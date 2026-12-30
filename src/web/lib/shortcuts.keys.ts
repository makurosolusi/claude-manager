// The one table of the page-wide keys: each action's default, and the user's own choice over it. The rules that listen, the sheet (`?`),
// tooltips and search all read it. It imports no rule file, since those import it.
import { useSyncExternalStore } from "react";
import { formatChord, parseChord, signOf, type Chord } from "../../shortcuts/shortcuts.chord.ts";
import { getJson } from "./api.client.ts";
import { CONFIG_PATH, type ConfigView } from "./settings.client.ts";

export interface Press { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }
/** What a rule needs of a keydown; a part left out counts as not pressed. */
export type KeyLike = Pick<Press, "metaKey" | "ctrlKey"> & Partial<Pick<Press, "key" | "code" | "altKey" | "shiftKey">>;

/** In table order: of two actions with the same key, the first one hears it. */
export const DEFAULTS = {
  dictate: { code: "KeyV", alt: true },
  conversation: { code: "KeyV", alt: true, shift: true },
  endConversation: { code: "KeyE", alt: true, shift: true },
  replies: { code: "KeyS", alt: true, shift: true },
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

const IDS = Object.keys(DEFAULTS) as ActionId[];
/** The `config.json` key of the user's choices: a list of "notes=Alt+Shift+KeyX". */
const SETTING = "shortcuts";

let chosen: ReadonlyMap<ActionId, Chord> = new Map();
let recording = false;
const listeners = new Set<() => void>();

const chordOf = (id: ActionId): Chord => chosen.get(id) ?? DEFAULTS[id];
const sameKey = (a: Chord, b: Chord): boolean => formatChord(a) === formatChord(b);
/** The action a key belongs to: the first in table order that has it. */
const ownerOf = (chord: Chord): ActionId | null => IDS.find((id) => sameKey(chordOf(id), chord)) ?? null;
/** The key an action is heard by; null when an earlier action has the same one. */
const liveChord = (id: ActionId): Chord | null => (ownerOf(chordOf(id)) === id ? chordOf(id) : null);

/** Whether a keydown is this chord; never while a new key is being typed in. For a key that is not in the table (an app window's ⌘N). */
export function pressed(c: Chord, e: KeyLike): boolean {
  if (recording || !!e.shiftKey !== !!c.shift) return false;
  // Option changes the typed character on a Mac, so the physical key counts; `key` covers synthetic events that have no code.
  // Ctrl with Alt is AltGr on Windows, which types a character.
  if (c.alt) return !!e.altKey && !e.metaKey && !e.ctrlKey && (e.code ? e.code === c.code : e.key?.toLowerCase() === signOf(c.code));
  if (!c.mod || e.altKey || !(e.metaKey || e.ctrlKey)) return false;
  // The typed letter, so ⌘K stays on the K of a Dvorak keyboard. Digits, and signs with Shift, type something else on many layouts.
  const byCode = c.code.startsWith("Digit") || (!!c.shift && !c.code.startsWith("Key"));
  return byCode ? e.code === c.code : e.key?.toLowerCase() === signOf(c.code);
}

/** The one action a keydown means, or null. */
export const actionOf = (e: KeyLike): ActionId | null => IDS.find((id) => pressed(chordOf(id), e)) ?? null;
/** Whether a keydown is the key of `id`. Where it may be pressed (typing, a dialog, the sidebar) stays with the rule that asks. */
export const hears = (id: ActionId, e: KeyLike): boolean => actionOf(e) === id;

const NO_PRESS: Press = { key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false };
/** The press of a chord on a Mac or elsewhere. */
export const pressFor = (c: Chord, mac: boolean): Press =>
  ({ ...NO_PRESS, key: signOf(c.code) ?? "", code: c.code, metaKey: !!c.mod && mac, ctrlKey: !!c.mod && !mac, altKey: !!c.alt, shiftKey: !!c.shift });
/** The press `id` is heard by; an empty one (`key: ""`) when an earlier action has its key. */
export const pressOf = (id: ActionId, mac: boolean): Press => {
  const c = liveChord(id);
  return c ? pressFor(c, mac) : NO_PRESS;
};

/** "⌥⇧N" on a Mac, "Alt+Shift+N" elsewhere; "" when an earlier action has its key. */
export function keyLabel(id: ActionId, mac: boolean): string {
  const c = liveChord(id);
  if (!c) return "";
  return [c.mod && (mac ? "⌘" : "Ctrl"), c.alt && (mac ? "⌥" : "Alt"), c.shift && (mac ? "⇧" : "Shift"), signOf(c.code)?.toUpperCase()].filter(Boolean).join(mac ? "" : "+");
}

/** The `aria-keyshortcuts` value; a Cmd/Ctrl key is written both ways, as both are heard. Undefined when there is no key. */
export function ariaKeys(id: ActionId): string | undefined {
  const c = liveChord(id);
  if (!c) return undefined;
  const rest = [c.alt && "Alt", c.shift && "Shift", signOf(c.code)?.toUpperCase()].filter(Boolean).join("+");
  return c.mod ? `Meta+${rest} Control+${rest}` : rest;
}

const onMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");
const subscribe = (f: () => void) => { listeners.add(f); return () => void listeners.delete(f); };
/** `keyLabel` for this computer; the component is drawn again when the key changes. */
export function useKeyLabel(id: ActionId | undefined): string {
  const label = () => (id ? keyLabel(id, onMac()) : "");
  return useSyncExternalStore(subscribe, label, label);
}

/** True when the user's own key for `id` is another than the default. */
export const isChanged = (id: ActionId): boolean => !sameKey(chordOf(id), DEFAULTS[id]);

/** Keys the browser or text editing owns with Cmd/Ctrl, with Cmd/Ctrl+Shift (they never reach the page), with Alt (menus, word moves) and with Alt+Shift (Edge). */
const TAKEN = { mod: "wtqcvxaznrlf", modShift: "ntw", alt: "def", altShift: "bit" };
/** Why no action can have this key; null when one can. */
function unusable(c: Chord): "bare" | "browser" | null {
  if (!c.mod && !c.alt) return "bare";
  if (c.mod && c.alt) return "browser"; // AltGr on Windows
  // Cmd/Ctrl with a digit is a browser tab, Alt with one types a character on a Mac; the page's own 1–9 rows use both.
  if (!c.shift && /^Digit[1-9]$/.test(c.code)) return "browser";
  const letters = c.alt ? (c.shift ? TAKEN.altShift : TAKEN.alt) : c.shift ? TAKEN.modShift : TAKEN.mod;
  return c.code.startsWith("Key") && letters.includes(signOf(c.code)!) ? "browser" : null;
}

export type KeyProblem = { why: "used"; by: ActionId } | { why: "bare" } | { why: "browser" };
/** Why `id` cannot have this key; null when it can. */
export function problemOf(id: ActionId, chord: Chord): KeyProblem | null {
  const why = unusable(chord);
  if (why) return { why };
  const by = ownerOf(chord);
  return by && by !== id ? { why: "used", by } : null;
}

/** One "action=chord" of the setting, or null when it names no action or no key an action can have. */
function readChoice(entry: string): [ActionId, Chord] | null {
  const at = entry.indexOf("=");
  const id = entry.slice(0, Math.max(at, 0)).trim(), chord = parseChord(entry.slice(at + 1));
  return Object.hasOwn(DEFAULTS, id) && chord && !unusable(chord) ? [id as ActionId, chord] : null;
}

/** Counts the reads and the changes, so an answer that comes late never undoes a newer choice. */
let turn = 0;
/** The user's choices, all at once: an entry that cannot be read is skipped, and the last one for an action wins. */
export function setOverrides(entries: readonly string[]): void {
  turn++;
  chosen = new Map(entries.flatMap((e) => { const c = readChoice(e); return c ? [c] : []; }));
  for (const f of listeners) f();
}

/** While a new key is typed in, no action hears a key. */
export function setRecording(on: boolean): void { recording = on; }
/** For a listener of a fixed key (Esc), which asks `hears` nothing. */
export const isRecording = (): boolean => recording;

async function readSetting(): Promise<void> {
  const mine = ++turn;
  let view: ConfigView;
  try {
    view = await getJson<ConfigView>(CONFIG_PATH);
  } catch {
    return; // no answer: the keys stay as they are, and the next focus asks again
  }
  if (mine !== turn) return;
  const value = view.settings.find((s) => s.key === SETTING)?.value;
  setOverrides(Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);
}

/** Reads the user's choices now and whenever the window gets the focus (they may have changed in another one). Returns the stop. */
export function loadShortcuts(): () => void {
  const again = () => void readSetting();
  again();
  window.addEventListener("focus", again);
  return () => window.removeEventListener("focus", again);
}
