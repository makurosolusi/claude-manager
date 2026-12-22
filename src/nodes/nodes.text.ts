import { KINDS } from "./nodes.types.ts";

// ESC sequences (CSI, OSC up to BEL or ST, two-byte), then any remaining C0/C1 control character.
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]/g;
// eslint-disable-next-line no-control-regex -- same
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const WHITESPACE = new RegExp("[\\t\\r\\n\\u2028\\u2029]+", "g");
const EMOJI = "\\p{Extended_Pictographic}";
/**
 * Characters nobody sees: zero-width and text-direction (bidi) controls, tag characters, fillers, variation selectors and other format
 * controls. They can make one name read as another, or carry words a model reads and a person does not. A joiner or an emoji style mark
 * is left only inside an emoji.
 */
export const INVISIBLE = new RegExp([
  "[\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180f\\u200b\\u200c\\u200e\\u200f\\u202a-\\u202e\\u2060-\\u206f\\u3164\\ufe00-\\ufe0e\\ufeff\\uffa0\\ufff0-\\ufffb]",
  "[\\u{13430}-\\u{1343f}\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}]",
  `(?<![${EMOJI}\\ufe0f\\u{1f3fb}-\\u{1f3ff}])\\u200d`, `\\u200d(?!${EMOJI})`,
  `(?<!${EMOJI})\\ufe0f(?!\\u20e3)`,
].join("|"), "gu");

/** `s` without the characters nobody sees; line breaks stay. */
export const stripInvisible = (s: string): string => s.replace(INVISIBLE, "");

/** The at sign and its look-alikes (full-width, small). Claude Code reads `@/path` in a prompt as "attach this file", whoever wrote it. */
export const AT_SIGNS = /[@＠﹫]/g;
/** Outside text for a chat session, where it must name no file to attach: every at sign as "(at)". */
export const noMentions = (s: string): string => s.replace(AT_SIGNS, "(at)");
/** `noMentions` for a whole chat turn: says what "(at)" stands for when one was replaced. */
export const chatSafe = (s: string): string => {
  const safe = noMentions(s);
  return safe === s ? s : `${safe}\n("(at)" stands for an at sign in what they wrote.)`;
};

/** One safe line of node-written text: escapes and control characters removed, newlines and tabs as single spaces, cut to `max` with "…". */
export function cleanLine(s: string, max: number): string {
  const line = stripInvisible(String(s).replace(ESCAPES, "").replace(WHITESPACE, " ").replace(CONTROLS, "")).trim();
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1))}…` : line;
}

/** The kind when it is a known one, otherwise "unknown" (a node's text never picks what the laptop prints). */
export const cleanKind = (k: unknown): string => ((KINDS as readonly unknown[]).includes(k) ? (k as string) : "unknown");
