// What a delivered turn looks like once it is typed into the claude TUI.

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/**
 * `text` made safe to paste into the TUI. The text comes from the dashboard, the MCP server or a worker brief, so it
 * must not drive the terminal: C0 controls (ESC included, so it can't end the bracketed paste and type keys; Ctrl-C,
 * Ctrl-D, ...) and DEL go, except newline and tab; C1 controls (U+0080–U+009F, 8-bit CSI among them) go; a CR becomes
 * a newline, since a CR is Enter, which would submit early. A leading `!` gets a space ahead of it, so the turn can't
 * switch the TUI to bash mode. A leading `/` stays: slash commands are a legitimate turn. Pure.
 */
export function sanitizePaste(text: string): string {
  const clean = text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]/g, "");
  return clean.startsWith("!") ? ` ${clean}` : clean;
}

/** `text`, sanitised, as one bracketed paste plus Enter. Pure. */
export const bracketedPaste = (text: string) => `${PASTE_START}${sanitizePaste(text)}${PASTE_END}\r`;
