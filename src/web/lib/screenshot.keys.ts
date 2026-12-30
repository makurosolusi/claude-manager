// The screenshot shortcut: Cmd+Shift+S on macOS, Ctrl+Shift+S elsewhere. Not used by the app, Monaco or the terminal; still skipped inside them.
import { hears, keyLabel } from "./shortcuts.keys.ts";

type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"> & { target: EventTarget | null };

const isMac = (platform: string): boolean => /mac|iphone|ipad/i.test(platform);

/** Shown in the button tooltip: only the keys of this platform, so no words to translate. */
export const screenshotKeyLabel = (platform: string): string => keyLabel("screenshot", isMac(platform));

/** Editors that own their own keys, so the shortcut must not fire inside them. */
const OWN_KEYS = ".monaco-editor, .xterm";

/** True for the shortcut, unless focus is in the code editor or the terminal. */
export function isScreenshotKey(e: KeyLike, platform: string): boolean {
  const mac = isMac(platform);
  // Only this platform's own one of Cmd and Ctrl; a key without either (Alt) has nothing to check.
  if (!hears("screenshot", e) || (mac ? e.ctrlKey : e.metaKey)) return false;
  const el = e.target as { closest?: (s: string) => unknown } | null;
  return !(typeof el?.closest === "function" && el.closest(OWN_KEYS));
}
