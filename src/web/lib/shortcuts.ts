// The rules that listen for the page-wide keys; the keys themselves are in shortcuts.keys.ts. The sheet that lists them (`?`) is shortcuts.list.ts.
import { isAppWindow } from "./install.app.ts";
import { actionOf, hears, pressed, type Press } from "./shortcuts.keys.ts";

export type { Press } from "./shortcuts.keys.ts";
type Mods = Pick<Press, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** ⌘K / Ctrl+K: the quick search. Shift or Alt held as well does not matter, unless that press is another action's key. */
export const isSearchKey = (e: Pick<Press, "key" | "metaKey" | "ctrlKey">): boolean =>
  hears("search", e) || (actionOf(e) === null && hears("search", { key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey }));
/** ⌘B / Ctrl+B in the Workspace: files and tools. */
export const isFilesKey = (e: Mods & Pick<Press, "key">): boolean => hears("files", e);
/** New chat's second key, in an app window. */
export const APP_NEW_CHAT = { code: "KeyN", mod: true };
/** ⌘⇧O / Ctrl+Shift+O in the Workspace: a new chat. In an app window ⌘N / Ctrl+N too; in a tab that key stays the browser's own new window. */
export const isNewChatKey = (e: Mods & Pick<Press, "key">, app = isAppWindow()): boolean => hears("newChat", e) || (app && pressed(APP_NEW_CHAT, e));

const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], .monaco-editor, .xterm";
/** `?` on its own, not while typing: the sheet itself. `covered`: a dialog is open and keeps its keys. */
export function isHelpKey(e: Pick<Press, "key" | "metaKey" | "ctrlKey" | "altKey"> & { isComposing?: boolean; defaultPrevented?: boolean }, target: { closest?: (s: string) => unknown } | null, covered: boolean): boolean {
  return e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !e.defaultPrevented && !covered && !target?.closest?.(TYPING);
}

type Plain = Mods & Pick<Press, "key"> & { isComposing?: boolean; repeat?: boolean; defaultPrevented?: boolean };
const bare = (e: Plain): boolean => !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !e.defaultPrevented;
/** ⌥⇧A: the focus goes to the newest approval on the page. */
export const isAnswerFocusKey = (e: Mods & Pick<Press, "key" | "code">): boolean => hears("approval", e);
export const SPEECH_PAUSE_KEY = "P";
/** ⌥⇧P: pauses the voice that speaks, or goes on; in the message box too (speech.buttons.tsx). */
export const isSpeechPauseKey = (e: Mods & Pick<Press, "key" | "code">): boolean => hears("speech", e);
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
