// The line the composer adds to a message to say what the owner points at (`focusLine`, web/lib/companion.focus.ts), read back
// and taken out again. Pure: the host and the page both use it.
import { stripReply } from "./reply.line.ts";
import { plainPasted, splitPasted } from "../attachments/pasted.text.ts";

/** focusLine() as sendWorkspaceMessage puts it: bracketed, last in the message. */
const TRAILING_LINE = /(?:^|\n\n)\[(Owner (is|may be) pointing at: ([^"\n]+) "([^"\n]*)" on \/\S* \(ref [^\n]*\))\]$/;

/** A quick answer's note (quick.client.ts `withNote`): one line, before the pointing line. It may name the order its words
 *  belong to: `(order <page>:<turn>)`. Spoken words are "By voice"; typed ones "On screen", which always names its order, so
 *  his own words in brackets are not taken for one. */
const NOTE_HEAD = String.raw`\[(?:By voice(?: \(order [^\s()]+\))?|On screen \(order [^\s()]+\)): `;
const TRAILING_VOICE = new RegExp(String.raw`(?:^|\n\n)${NOTE_HEAD}([^\n]*)\]$`);
const ORDER_NAMED = /^\[(?:By voice|On screen) \(order ([^\s()]+:\d+)\)/gm;

/** The keys (`<page>:<turn>`) of all voice orders named in a text; several messages may be joined in it. */
export const voiceOrdersIn = (text: string): string[] => Array.from(text.matchAll(ORDER_NAMED), (m) => m[1]!);

/** A sent message as the owner's own words and, apart, the lines that were added to it (null when there is none). */
export function splitPointing(text: string): { text: string; pointing: { line: string; role: string; label: string; sure: boolean } | null; voice: string | null } {
  const m = TRAILING_LINE.exec(text);
  const rest = m ? text.slice(0, m.index) : text;
  const v = TRAILING_VOICE.exec(rest);
  return {
    text: v ? rest.slice(0, v.index) : rest,
    pointing: m ? { line: m[1]!, role: m[3]!, label: m[4]!, sure: m[2] === "is" } : null,
    voice: v ? v[1]! : null,
  };
}

const OPENING = ["[Owner is pointing at: ", "[Owner may be pointing at: ", "[By voice", "[On screen (order "];
/** A whole added line anywhere in stored text (several messages joined). */
const WHOLE_LINE = new RegExp(String.raw`^(?:\[Owner (?:is|may be) pointing at: [^\n]*\(ref [^\n]*\)|${NOTE_HEAD}[^\n]*)\]$`, "gm");

/** The last line of a text that a length cap cut inside an added line, also inside its first words. */
const cutStart = (text: string): number => {
  const at = text.lastIndexOf("\n\n[");
  if (at < 0) return -1;
  const tail = text.slice(at + 2);
  return !tail.includes("\n") && OPENING.some((o) => tail.startsWith(o) || (tail.length >= "[Own".length && o.startsWith(tail))) ? at : -1;
};

function withoutAdded(words: string): string {
  const whole = stripReply(words).replace(WHOLE_LINE, "");
  const cut = cutStart(whole);
  return (cut < 0 ? whole : whole.slice(0, cut)).replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Stored text with every pointing line and voice note gone (at its end, in the middle, or cut off by a length cap) and every
 * reply block. Long pastes stand as their plain text, which is not cleaned.
 */
export const stripPointing = (text: string): string => plainPasted(text, withoutAdded);

/** Where a stored message lost its middle (`ownerSaid`, host/owner.words.ts). */
const GAP = "\n…\n";
const PASTE_END = /(?:^|\n)<\/pasted_content>/, PASTE_START = /^<pasted_content(?:[ \t][^<>\n]*)?>\n/m;

/**
 * Only what he typed: as `stripPointing`, and every long paste gone too. Behind a cut the text is his again, a "don't" may stand
 * there; only when a paste ends there without having begun there is it still that paste.
 */
export function typedWords(text: string): string {
  const typed = (part: string): string => withoutAdded(splitPasted(part).words);
  const gap = text.lastIndexOf(GAP);
  if (gap < 0) return typed(text);
  const tail = text.slice(gap + GAP.length), end = PASTE_END.exec(tail), start = PASTE_START.exec(tail);
  const inPaste = end !== null && (start === null || end.index < start.index);
  return [typed(text.slice(0, gap)), typed(inPaste ? tail.slice(end.index + end[0].length) : tail)].filter(Boolean).join(GAP);
}
