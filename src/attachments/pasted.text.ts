// A very long paste is a card beside the message box. It travels inside the message, after the owner's words, as
// `<pasted-text>` blocks; this module is the one place that writes and reads that form. Pure: no DOM.
import { stripReply } from "../tasks/reply.line.ts";

/** A paste longer than this, in characters or in lines, no longer fits the box without scrolling. */
export const PASTE_CHARS_MAX = 1000;
export const PASTE_LINES_MAX = 12;

/** Lines of `text`; the line end that closes the last one is not another line. */
export const lineCount = (text: string): number => text.replace(/(\r\n|\r|\n)$/, "").split(/\r\n|\r|\n/).length;

export const isLongPaste = (text: string): boolean => text.trim() !== "" && (text.length > PASTE_CHARS_MAX || lineCount(text) > PASTE_LINES_MAX);

/** The first line of `text` that says something. */
export const firstLine = (text: string): string => /\S[^\r\n]*/.exec(text)?.[0].trimEnd() ?? "";

function block(text: string): string {
  let tag = "pasted-text";
  for (let n = 2; text.includes(`</${tag}>`); n++) tag = `pasted-text-${n}`;
  return `<${tag}>\n${text}\n</${tag}>`;
}

/** The one string of a message: his words, an empty line, then a block per card. */
export function withPasted(words: string, pasted: readonly string[]): string {
  if (!pasted.length) return words;
  const blocks = pasted.map(block).join("\n");
  return words ? `${words}\n\n${blocks}` : blocks;
}

/** `withPasted` read back. A block without its end (a cut text) runs to the end; what stands after the last block is words. */
export function splitPasted(message: string): { words: string; pasted: string[] } {
  const open = /^<(pasted-text(?:-\d+)?)>\n/gm;
  const pasted: string[] = [];
  let words = "", from = 0;
  for (let m = open.exec(message); m; m = open.exec(message)) {
    const between = message.slice(from, m.index);
    if (!pasted.length) words = between.replace(/\n\n$/, "");
    else if (between !== "\n") words += between;
    const start = m.index + m[0].length;
    const close = `\n</${m[1]}>`;
    const end = message.indexOf(close, start);
    pasted.push(message.slice(start, end < 0 ? undefined : end));
    from = end < 0 ? message.length : end + close.length;
    open.lastIndex = from;
  }
  return { words: words + message.slice(from), pasted };
}

/** What a short line says of a message: his words, else the first card's first line. */
export function shortOf(message: string): string {
  const { words, pasted } = splitPasted(message);
  if (!pasted.length) return message;
  return stripReply(words).trim() ? words : firstLine(pasted[0]!);
}
