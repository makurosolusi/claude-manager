import { namesIndonesian } from "../lang/lang.ts";

// The numbers that tie words to pictures, shared by the host and the web page (no node imports).
//  - A mark is what the owner sees and types: "[Image 2]" or "[Gambar 2]", the second picture of that message.
//  - A label is what only the model sees: a text block "Image 2 (login.png):" right before that picture's block. The host adds
//    labels on the way out (`wireContent`), and every reader of a user turn drops them again (`withoutLabels`).

export type PictureWord = "Image" | "Gambar";

/** The word of a new mark, from the setting "Managers write to me in". */
export const pictureWord = (ownerLanguage: string | null | undefined): PictureWord => (namesIndonesian(ownerLanguage) ? "Gambar" : "Image");
export const pictureMark = (n: number, word: PictureWord = "Image"): string => `[${word} ${n}]`;

const markRe = () => /\[(?:image|gambar) ([1-9]\d{0,2})\]/gi;

export type MarkPart = { text: string; n?: number };
/** `text` cut at its marks; `has` says which numbers exist in the message, any other bracket text stays text. */
export function splitMarks(text: string, has: (n: number) => boolean): MarkPart[] {
  const out: MarkPart[] = [];
  let at = 0;
  for (const m of text.matchAll(markRe())) {
    const n = Number(m[1]);
    if (!has(n)) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], n });
    at = m.index + m[0].length;
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at) });
  return out;
}

/** True when `text` holds marks and nothing else (it names no topic). */
export const onlyMarks = (text: string): boolean => text.trim() !== "" && text.replace(markRe(), "").trim() === "";

/** `text` with each mark of the message's `count` pictures renumbered by `to`, or cut (with one space it stood in) where `to` is null. */
function changeMarks(text: string, count: number, to: (n: number) => number | null): string {
  let out = "";
  let cut = false;
  for (const p of splitMarks(text, (k) => k <= count)) {
    const n = p.n ? to(p.n) : 0;
    if (n === null) { cut = true; continue; }
    let next = n ? p.text.replace(/\d+/, String(n)) : p.text;
    if (cut) {
      if (next.startsWith(" ") && (out === "" || /\s$/.test(out))) next = next.slice(1);
      else if (/^[\n.,;:!?)]/.test(next)) out = out.replace(/ $/, "");
    }
    cut = false;
    out += next;
  }
  return cut ? out.replace(/ $/, "") : out;
}

/** The marks shifted by `by`, for pictures that land behind others. */
export const shiftMarks = (text: string, count: number, by: number): string => changeMarks(text, count, (n) => n + by);
/** The marks of picture `n` of `count` taken out; `renumber`: the picture is gone too, so later ones move up. */
export const withoutPicture = (text: string, n: number, count: number, renumber: boolean): string =>
  changeMarks(text, count, (k) => (k === n ? null : k > n && renumber ? k - 1 : k));
/** The marks before the first word taken out, for a title: inside a sentence a mark is one of its words and stays. */
export const withoutLeadingMarks = (text: string): string => text.replace(/^(?:\s*\[(?:image|gambar) [1-9]\d{0,2}\])+\s*/i, "");
/** Every mark taken out, for a text that goes on without its pictures. */
export const withoutMarks = (text: string): string => changeMarks(text, Infinity, () => null);

/** What goes in at `[start, end)` of `text` for `marks` (after `words` pasted with them): one space around them only where the text needs it. */
export function markInsertion(text: string, start: number, end: number, marks: readonly string[], words = ""): string {
  const before = words || text.slice(0, start);
  const lead = !marks.length || before === "" || /[\s([{"'“‘]$/.test(before) ? "" : " ";
  // At the end of the text the next word needs the space too.
  const after = !marks.length || /^[\s.,;:!?)\]}"'”’]/.test(text.slice(end)) ? "" : " ";
  return `${words}${lead}${marks.join(" ")}${after}`;
}

/** Names a paste or screenshot gets by default ("image.png", "image-1.png", "Pasted image…", "Screenshot 2026-…"): they say nothing. */
const GENERIC_NAME = /^(?:(?:image|img|photo|picture|clipboard|untitled|pasted)(?:[ _-]?\(?\d+\)?)?|(?:pasted[ _-]?image|screen[ _-]?shot)\b.*)(?:\.\w{2,5})?$/i;
export const isGenericName = (name: string): boolean => GENERIC_NAME.test(name.trim());

/** What a picture is to the turn it goes with. Host only: it becomes the label, never part of the image block. */
export interface PictureTag {
  /** Its number in its own message; absent = its place among this turn's pictures. */
  n?: number;
  name?: string;
  /** It comes from a message before this one: which of them (1 = the oldest). */
  earlier?: number;
}

const NAME_MAX = 60;
const LABEL = String.raw`Image \d+(?: from earlier message (\d+))?(?: \([\p{L}\p{N} _-]+(?:\.[A-Za-z0-9]{1,5})?\))?:`;
const LABEL_RE = new RegExp(`^${LABEL}$`, "u");
const LEADING_LABELS_RE = new RegExp(`^(?:${LABEL}(?:\n|$))+`, "u");

/** A file name fit for a label: letters, digits, spaces, "_", "-" and one extension, so no name reads as a sentence, a quote or a tag. */
function labelName(raw: string): string {
  const name = raw.normalize("NFC").trim(); // macOS names carry accents as separate characters
  const ext = /\.[A-Za-z0-9]{1,5}$/.exec(name)?.[0] ?? "";
  const base = name.slice(0, ext ? -ext.length : undefined).replace(/[^\p{L}\p{N}_-]+/gu, " ").trim();
  const short = Array.from(base).slice(0, NAME_MAX - ext.length).join("").trim();
  return short && `${short}${ext}`;
}

function labelOf(tag: PictureTag, n: number): string {
  const name = tag.name && !isGenericName(tag.name) ? labelName(tag.name) : "";
  return `Image ${tag.n ?? n}${tag.earlier ? ` from earlier message ${tag.earlier}` : ""}${name ? ` (${name})` : ""}:`;
}

type Block = { type: string; text?: unknown };
type TextBlock = { type: "text"; text: string };

/** One user turn as the model gets it: each picture right after its label, then the text, whole and last. Plain text without pictures. */
export function wireContent<B extends { type: "image"; tag?: PictureTag }>(text: string, images: readonly B[]): string | (TextBlock | Omit<B, "tag">)[] {
  if (!images.length) return text;
  let own = 0;
  const labelled = images.flatMap(({ tag = {}, ...block }) => [{ type: "text" as const, text: labelOf(tag, tag.earlier ? 1 : ++own) }, block]);
  return [...labelled, { type: "text", text }];
}

const isLabel = (content: readonly Block[], i: number): boolean => {
  const b = content[i];
  return b?.type === "text" && typeof b.text === "string" && content[i + 1]?.type === "image" && LABEL_RE.test(b.text);
};

/** A user turn's content without our labels: what the owner said. Anything else (a string, older turns) comes back as it is. */
export const withoutLabels = <T>(content: T): T => (Array.isArray(content) ? (content.filter((_, i) => !isLabel(content, i)) as T) : content);

/** True when the picture at `i` was labelled as one of an earlier message. */
export const isEarlierPicture = (content: readonly Block[], i: number): boolean => i > 0 && isLabel(content, i - 1) && !!LABEL_RE.exec(String(content[i - 1]!.text))?.[1];

/** The prompt Claude Code hands its prompt hook for a turn: the text blocks joined, labels included (seen on 2.1.345). */
export const hookPromptOf = (content: string | readonly Block[]): string =>
  typeof content === "string" ? content : content.flatMap((b) => (b.type === "text" ? [String(b.text)] : [])).join("\n");

/**
 * The words of a hook's prompt, without the label lines at its very start: what may be judged as the owner's. Only a host
 * session (`hostSession`, CLAUDE_MANAGER_HOST_SESSION) has labels; any other prompt comes back as it is. Checks that compare
 * the prompt with a record (its hash, the host's delivered turns) take the prompt itself, as the record holds the labels too.
 */
export const promptWords = (prompt: string, hostSession: string | undefined): string => (hostSession ? prompt.replace(LEADING_LABELS_RE, "") : prompt);

/** The number of each image of a message, by its index there (a gap keeps the numbers of the rest); null for one carried from an earlier message (those come first). */
export function pictureNumbers(images: readonly { idx?: number; earlier?: boolean }[]): (number | null)[] {
  const at = images.map((im, i) => im.idx ?? i);
  const carried = Math.max(0, ...images.map((im, i) => (im.earlier ? at[i]! + 1 : 0)));
  return images.map((im, i) => (im.earlier ? null : at[i]! - carried + 1));
}
