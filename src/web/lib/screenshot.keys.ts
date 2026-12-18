// The screenshot shortcut: Cmd+Shift+S on macOS, Ctrl+Shift+S elsewhere. Not used by the app, Monaco or the terminal; still skipped inside them.

type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"> & { target: EventTarget | null };

/** Shown in the button tooltip. */
export const SCREENSHOT_KEY_LABEL = "Ctrl+Shift+S; Cmd+Shift+S on Mac";

/** Editors that own their own keys, so the shortcut must not fire inside them. */
const OWN_KEYS = ".monaco-editor, .xterm";

/** True for the shortcut, unless focus is in the code editor or the terminal. */
export function isScreenshotKey(e: KeyLike, platform: string): boolean {
  const mac = /mac|iphone|ipad/i.test(platform);
  if (e.key.toLowerCase() !== "s" || !e.shiftKey || e.altKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return false;
  const el = e.target as { closest?: (s: string) => unknown } | null;
  return !(typeof el?.closest === "function" && el.closest(OWN_KEYS));
}
