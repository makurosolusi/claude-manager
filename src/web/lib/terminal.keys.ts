// Native-terminal keys for the web terminal. xterm.js sends a modified arrow as a CSI (`ESC [ 1 ; 3 D` for Alt+Left); readline
// and zsh bind no such sequence, so they take `ESC [ 1` as an unbound chord and print the rest (`;3D`). The bytes reach the PTY
// intact (`inputChunks` only splits at 64 KiB); the shell just does not understand them. So these chords send what the shell binds.

export interface KeyLike { type: string; key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; isComposing?: boolean }

const ESC = "\x1b";
const WORD_BACK = `${ESC}b`;
const WORD_FORWARD = `${ESC}f`;
const DELETE_WORD = `${ESC}\x7f`;
const LINE_START = "\x01"; // Ctrl-A
const LINE_END = "\x05"; // Ctrl-E
const DELETE_TO_START = "\x15"; // Ctrl-U
/** Chord the terminal swallows: it has no meaning for a shell and would print as garbage. */
export const SWALLOW = "";

/** True on macOS, where Cmd is the line-level modifier and Ctrl+Arrow is also word movement. */
export const isMacPlatform = (nav: { platform?: string; userAgent?: string } = typeof navigator === "undefined" ? {} : navigator): boolean =>
  /Mac|iPhone|iPad/.test(nav.platform ?? nav.userAgent ?? "");

/**
 * The bytes to send for a chord, `SWALLOW` ("") to send nothing, or null to leave the key to xterm.js (plain keys, Ctrl+C, paste).
 * On other systems Ctrl takes the place of Cmd for delete-to-start; Home and End already move to the line ends there.
 */
export function terminalKeyBytes(e: KeyLike, mac: boolean, altScreen = false): string | null {
  if (altScreen || e.type !== "keydown" || e.isComposing) return null; // full-screen apps get xterm's default sequences
  const { key, altKey, ctrlKey, metaKey, shiftKey } = e;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const back = key === "ArrowLeft";
    if (mac && metaKey && !altKey && !ctrlKey) return back ? LINE_START : LINE_END;
    if ((altKey || ctrlKey) && !metaKey) return back ? WORD_BACK : WORD_FORWARD;
    return shiftKey || metaKey ? SWALLOW : null;
  }
  if (key === "ArrowUp" || key === "ArrowDown") return shiftKey || ctrlKey || altKey || metaKey ? SWALLOW : null;
  if (key === "Backspace") {
    if (mac && metaKey && !altKey && !ctrlKey) return DELETE_TO_START;
    if (altKey && !metaKey && !ctrlKey) return DELETE_WORD;
    if (!mac && ctrlKey && !altKey && !metaKey) return DELETE_WORD;
  }
  return null;
}
