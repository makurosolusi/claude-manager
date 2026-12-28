// The rules that listen for the page-wide keys. The sheet that lists them (`?`) is shortcuts.list.ts.
import { isAppWindow } from "./install.app.ts";
import { isAltShift } from "./workspace.floats.ts";

export interface Press { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }
type Mods = Pick<Press, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** ⌘K / Ctrl+K: the quick search. */
export const isSearchKey = (e: Pick<Press, "key" | "metaKey" | "ctrlKey">): boolean => e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey);
const chord = (e: Mods & Pick<Press, "key">, key: string, shift: boolean): boolean => (e.metaKey || e.ctrlKey) && !e.altKey && e.shiftKey === shift && e.key.toLowerCase() === key;
/** ⌘B / Ctrl+B in the Workspace: files and tools. */
export const isFilesKey = (e: Mods & Pick<Press, "key">): boolean => chord(e, "b", false);
/** ⌘⇧O / Ctrl+Shift+O in the Workspace: a new chat. In an app window ⌘N / Ctrl+N too; in a tab that key stays the browser's own new window. */
export const isNewChatKey = (e: Mods & Pick<Press, "key">, app = isAppWindow()): boolean => chord(e, "o", true) || (app && chord(e, "n", false));

const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], .monaco-editor, .xterm";
/** `?` on its own, not while typing: the sheet itself. `covered`: a dialog is open and keeps its keys. */
export function isHelpKey(e: Pick<Press, "key" | "metaKey" | "ctrlKey" | "altKey"> & { isComposing?: boolean; defaultPrevented?: boolean }, target: { closest?: (s: string) => unknown } | null, covered: boolean): boolean {
  return e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !e.defaultPrevented && !covered && !target?.closest?.(TYPING);
}

type Plain = Mods & Pick<Press, "key"> & { isComposing?: boolean; repeat?: boolean; defaultPrevented?: boolean };
const bare = (e: Plain): boolean => !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !e.defaultPrevented;
/** ⌥⇧A: the focus goes to the newest approval on the page. */
export const isAnswerFocusKey = (e: Mods & Pick<Press, "key" | "code">): boolean => isAltShift(e, "A");
export const SPEECH_PAUSE_KEY = "P";
/** ⌥⇧P: pauses the voice that speaks, or goes on; in the message box too (speech.buttons.tsx). */
export const isSpeechPauseKey = (e: Mods & Pick<Press, "key" | "code">): boolean => isAltShift(e, SPEECH_PAUSE_KEY);
/** Y and N on an approval that has the focus. A held key is one press. */
export function answerKeyOf(e: Plain): "allow" | "deny" | null {
  if (!bare(e) || e.repeat) return null;
  const key = e.key.toLowerCase();
  return key === "y" ? "allow" : key === "n" ? "deny" : null;
}
const MESSAGE_KEYS: Record<string, "next" | "previous" | "newest"> = { j: "next", k: "previous", g: "newest" };
/** J, K and G in the open chat, not while typing. */
export const messageKeyOf = (e: Plain, target: { closest?: (s: string) => unknown } | null): "next" | "previous" | "newest" | null =>
  bare(e) && !target?.closest?.(TYPING) ? MESSAGE_KEYS[e.key.toLowerCase()] ?? null : null;
