import { headingCategory, parseItem } from "../whatsnew/whatsnew.parse.ts";
import { HIGHLIGHT_MARK } from "../whatsnew/whatsnew.fragment.ts";
import { unlink } from "../whatsnew/whatsnew.types.ts";
import type { ReleaseNote } from "./update.offer.types.ts";

// "What is new" of the update dialog: the bold titles of a release's text (CHANGELOG.md sections), as plain text.

const MAX_NOTES = 6;
const MAX_TEXT = 200;
/** Read limits: a release text is a few KB; a huge or odd one must not hold up the answer. */
const MAX_BODY = 64 * 1024;
const MAX_BULLET = 2000;
const KINDS = ["new", "improved", "fixed"] as const;
/** Stands for the highlight mark while the other comments are removed. */
const MARKED = "\u0001";
/** "[Open X](#/…)" closing a line is a button in What's new; inside a sentence a jump link's words stay. */
const TRAILING_JUMPS = /(?:\s*\[Open [^\]]*\]\(#\/[^)\s]*\))+[\s.]*$/;

const plain = (s: string) =>
  unlink(s.replace(TRAILING_JUMPS, ""))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^<>]*>/gi, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/(?<![\w*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\w*])/g, "$1")
    .replace(/(?<!\w)_(?!\s)([^_]+?)(?<!\s)_(?!\w)/g, "$1")
    .replaceAll(MARKED, " ")
    .replace(/\s+/g, " ")
    .trim();

function cut(s: string): string {
  if (s.length <= MAX_TEXT) return s;
  const head = s.slice(0, MAX_TEXT - 1);
  const space = head.lastIndexOf(" ");
  return `${head.slice(0, space > 0 ? space : head.length).replace(/[\s,;:]+$/, "")}…`;
}

type Found = ReleaseNote & { highlight: boolean };

/** One bullet with a bold title to a note; null for any other. */
function note(raw: string, kind: ReleaseNote["kind"]): Found | null {
  const highlight = raw.includes(MARKED);
  const text = raw.replaceAll(MARKED, " ").trim().slice(0, MAX_BULLET);
  const bold = /^\*\*(.+?)\*\*(.*)$/s.exec(text);
  const item = bold && parseItem(text, kind);
  if (!item || item.category !== kind) return null;
  // parseItem decides whether the bold run is the title; a bold word inside a sentence gives another one.
  const lead = unlink(bold[1]!).replace(/\*\*|__|`/g, "").trim().replace(/[.:]$/, "");
  const found = unlink(item.title);
  if (found !== lead && !(found.endsWith("…") && lead.startsWith(found.slice(0, -1)))) return null;
  const title = cut(plain(bold[1]!).replace(/[.:]$/, ""));
  return title ? { kind, title, text: cut(plain(bold[2]!.replace(/^[\s,;:.—–-]+/, ""))), highlight } : null;
}

/** New first, then improved, then fixed, highlights first inside each; at most six, [] when the text has no such titles. */
export function releaseNotes(body: string): ReleaseNote[] {
  const md = body.slice(0, MAX_BODY).replaceAll(HIGHLIGHT_MARK, MARKED).replace(/<!--[\s\S]*?(?:-->|$)/g, " ");
  const found: Found[] = [];
  let kind: ReleaseNote["kind"] | null = null;
  let bullet: string | null = null;
  const flush = () => {
    const n = bullet !== null && kind ? note(bullet, kind) : null;
    if (n) found.push(n);
    bullet = null;
  };
  for (const line of md.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) {
      flush();
      const category = headingCategory(line.replace(/^#+\s+/, ""));
      // Only the three changelog headings: headingCategory calls any other heading an improvement.
      kind = /^#+\s+(added|changed|fixed)\b/i.test(line) && category !== "breaking" ? category : null;
    } else if (/^[-*] /.test(line)) {
      flush();
      bullet = line.slice(2);
    } else if (bullet !== null && /^\s+\S/.test(line)) bullet += ` ${line.trim()}`;
    else flush();
  }
  flush();
  found.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || Number(b.highlight) - Number(a.highlight));
  return found.slice(0, MAX_NOTES).map(({ kind, title, text }) => ({ kind, title, text }));
}
