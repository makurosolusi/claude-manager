// What a reply says about the pictures and recordings it shows (T-1863). Pure text work: the chat draws from it and the
// reply check (voice.lint.ts) uses it on the synchronous Stop hook, so it imports nothing heavy.
import { splitPaths, type PathPart } from "./chat.paths.ts";

/** A picture's words: a title and explanation, or "picture `of[0]` of `of[1]`" when several came without their own. */
export interface PictureWords { title?: string; explain?: string; of?: [number, number] }

export interface ReplyPictures {
  /** By path as written. */
  words: Map<string, PictureWords>;
  /** Lines (trimmed) whose words moved to the cards, each with the paths they describe; `lead` names pictures on the lines below. */
  used: Map<string, { paths: string[]; lead: boolean }>;
  /** Picture paths shown with no words of their own. */
  bare: string[];
}

/** A picture or recording has no title of its own, so the words around it in the reply name it. */
export const MEDIA = /\.(?:png|jpe?g|gif|webp|avif|svg|mp4|webm|mp3|wav)$/i;
/** A caption taken from a line is cut here, on a word. */
const CAPTION_MAX = 80;
/** A card's title is cut here, on a word. */
export const TITLE_MAX = 60;
/** A longer line stays in the text too: the card's two lines cannot hold it. */
const HIDE_MAX = 200;

export const cutOnWord = (text: string, max: number): string => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : max)}…`;
};
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The text between `[` and `](` right before a path, when the reply linked or embedded it. */
export const captionBefore = (before: string): string | undefined => (before.endsWith("](") ? before.slice(before.lastIndexOf("[") + 1, -2).trim() || undefined : undefined);

/** One line of a reply (its paths already left out) as plain words; "" when nothing readable is left. */
export function lineWords(line: string, max = CAPTION_MAX): string {
  const plain = line
    .replace(/^\s*```.*$/, "")
    .replace(/^\s*(?:(?:[-*+>]|#{1,6}|\d+[.)])\s+)+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|[*`~|]|\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s:;,.\-–—]+|[\s:;,.\-–—]+$/g, "");
  return /[\p{L}\p{N}]/u.test(plain) ? cutOnWord(plain, max) : "";
}

/** A file name as words: no extension, dashes to spaces, first letter capital. */
export function readableName(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return capital(name.replace(/\.[A-Za-z0-9]{1,7}$/, "").replace(/[-_.]+/g, " ").trim() || name);
}

/** A name that is mostly numbers and ids (a screenshot's stamp) says nothing to him. */
export function machineMade(path: string): boolean {
  const words = readableName(path).split(/\s+/);
  const ids = words.filter((w) => /\d/.test(w) || /^[a-f]{6,}$/i.test(w));
  return ids.join("").length * 2 >= words.join("").length;
}

/** The time a file name is stamped with ("…-2026-12-26T08-15-02Z.png"), as an ISO string. */
export function nameStamp(path: string): string | undefined {
  const m = /(\d{4}-\d\d-\d\d)[T_](\d\d)[-:.]?(\d\d)(?:[-:.]?(\d\d)(?:[-.]?\d{3})?)?(Z?)/.exec(path.split(/[\\/]/).pop() ?? "");
  if (!m) return undefined;
  const at = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4] ?? "00"}${m[5]}`);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** Words cut into title and explanation at the first dash, colon or full stop; a title too long keeps all of them below it. */
export function titled(words: string): PictureWords {
  const at = /\s+[-–—]\s+|\s*—\s*|:\s+|\.\s+/.exec(words);
  const head = at ? words.slice(0, at.index) : words;
  if (head.length > TITLE_MAX) return { title: cutOnWord(head, TITLE_MAX), explain: words };
  return { title: capital(head), ...(at ? { explain: capital(words.slice(at.index + at[0].length)) } : {}) };
}

const MARKER = /^\s*(?:(?:[-*+>]|#{1,6}|\d+[.)])\s+(?:\[[ xX]\]\s+)?)+/;
const DECORATION = /^[\s`*_,;.]*$/;
/** What stands between the words and a path for them to be that picture's own. */
const BEFORE_PATH = /(?:[:|(→]|\s[-–]|—)$/;
const AFTER_PATH = /^(?:[:|(→—]|[-–]\s)/;

const pathsOf = (parts: readonly PathPart[]) => parts.flatMap((p) => (p.kind === "path" ? [p.path] : []));
const textOf = (parts: readonly PathPart[]) => parts.map((p) => (p.kind === "text" ? p.text : "")).join("");

/** The pictures of a line that holds nothing but picture paths, else none. */
function barePaths(parts: readonly PathPart[]): string[] {
  const paths = pathsOf(parts);
  return paths.length && paths.every((p) => MEDIA.test(p)) && DECORATION.test(textOf(parts)) ? paths : [];
}

/** The words one line gives its one picture: a link's or alt text, or the words before or after it. `whole` when the line is only that. */
export function lineCaption(line: string): { path: string; words: PictureWords; whole: boolean } | null {
  const parts = splitPaths(line.replace(MARKER, ""));
  const at = parts.findIndex((p) => p.kind === "path");
  const part = parts[at];
  if (!part || part.kind !== "path" || !MEDIA.test(part.path) || pathsOf(parts).length !== 1) return null;
  const before = textOf(parts.slice(0, at));
  const after = textOf(parts.slice(at + 1));
  const linked = captionBefore(before);
  const found = (words: string, whole: boolean) => (words ? { path: part.path, words: titled(words), whole: whole && line.length <= HIDE_MAX && !/https?:\/\/|\|/.test(line) } : null);
  if (linked) return found(lineWords(linked, Infinity), /^\s*!?\[[^\]]*\]\($/.test(before) && /^\)[\s.]*$/.test(after));
  const lead = before.replace(/[\s`*_]+$/, "");
  const tail = after.replace(/^[\s`*_]+/, "");
  if (DECORATION.test(after.replace(/\)/g, "")) && BEFORE_PATH.test(lead)) return found(lineWords(lead.replace(/\($/, ""), Infinity), true);
  if (DECORATION.test(before) && AFTER_PATH.test(tail)) return found(lineWords(tail.replace(/^\(|\)[\s.]*$/g, ""), Infinity), true);
  return null;
}

/** The things a lead line lists ("Before, after and the card:"); none unless it ends in a colon and every one fits a title. */
export function leadItems(line: string): string[] {
  if (!/:[\s*_]*$/.test(line) || pathsOf(splitPaths(line)).length) return [];
  const items = lineWords(line, Infinity).split(/\s*,\s*(?:(?:dan|and)\s+|&\s*)?|\s+(?:dan|and)\s+|\s*&\s*/i).filter(Boolean);
  return items.every((i) => i.length <= TITLE_MAX) ? items.map(capital) : [];
}

/** Every picture of a reply with its words: its own line or link first, else its share of the lead line above the run it is in. */
export function replyPictures(text: string): ReplyPictures {
  const out: ReplyPictures = { words: new Map(), used: new Map(), bare: [] };
  let lead = "";
  let run: string[] = [];
  let fenced = false;
  const close = () => {
    if (run.length) {
      const items = run.length > 1 ? leadItems(lead) : [];
      const listed = items.length === run.length;
      run.forEach((path, i) => {
        if (!listed) out.bare.push(path);
        if (!out.words.has(path)) out.words.set(path, listed ? titled(items[i]!) : run.length > 1 ? { of: [i + 1, run.length] } : {});
      });
      if (listed) out.used.set(lead, { paths: run, lead: true });
      run = [];
      lead = "";
    }
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^```/.test(line)) { close(); lead = ""; fenced = !fenced; continue; }
    if (fenced || !line) continue;
    const bare = line.startsWith(">") ? [] : barePaths(splitPaths(line.replace(MARKER, "")));
    if (bare.length) { run.push(...bare); continue; }
    close();
    lead = line;
    const own = lineCaption(line);
    if (!own) continue;
    out.words.set(own.path, own.words);
    if (own.whole) out.used.set(line, { paths: [own.path], lead: false });
  }
  close();
  return out;
}
