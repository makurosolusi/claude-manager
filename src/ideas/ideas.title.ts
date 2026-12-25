// A title for an idea, worked out from its text each time it is shown. The web page imports this file: no Bun or node here.

import { withoutMarks } from "../attachments/picture.marks.ts";
import { stripPointing } from "../tasks/pointing.line.ts";

/** Longest title (characters), the "…" included. */
export const IDEA_TITLE_MAX = 60;
/** A sentence with fewer words says too little, and nothing is cut down below this. */
const MIN_WORDS = 3;

/** Openings that name no topic, Indonesian then English; only ever taken off the start. */
const FILLERS = [
  "menurutku", "menurut saya", "menurut gue", "jujur saja", "jujur aja", "jujur", "bagaimana agar", "bagaimana supaya", "bagaimana kalau", "bagaimana caranya",
  "bagaimana", "gimana caranya", "gimana agar", "gimana kalau", "gimana", "seharusnya", "harusnya", "harunya", "sebaiknya", "tolong", "coba", "saya mau", "aku mau",
  "saya ingin", "aku ingin", "saya pengen", "saya rasa", "aku rasa", "sepertinya", "kayaknya", "bisakah", "mungkin", "jadi", "oke", "nah", "lalu", "dan",
  "please", "can you", "could you", "i think", "i want to", "i want", "i would like to", "i'd like to", "maybe we should", "maybe", "we should", "we need to",
  "it would be nice if", "how about", "what if", "let's", "honestly", "so", "also", "okay", "ok", "hey",
];
/** Weak words that only open what is said about a place ("Ide: …"). */
const AFTER_PLACE = ["bisa diberikan", "bisa dibuat", "bisa", "diberikan", "ada", "aku melihat", "saya melihat", "it should"];
const opening = (list: string[]): RegExp => new RegExp(`^(?:${[...list].sort((a, b) => b.length - a.length).join("|")})(?![\\p{L}\\p{N}'’])[\\s,.:;-]*`, "iu");
const FILLER = opening(FILLERS);
const REST_FILLER = opening([...FILLERS, ...AFTER_PLACE]);
/** A place named first, then a word that starts what is wanted there: the place (at most 3 words) is the topic. */
const PLACES = [
  /^(?:pada|di|untuk|dalam)\s+(?:(?:bagian|halaman|menu|tab)\s+)?((?:[\p{L}\p{N}'’-]+\s+){0,2}?[\p{L}\p{N}'’-]+)\s*,?\s+(?=(?:harusnya|harunya|seharusnya|sebaiknya|bisa|aku melihat|saya melihat|saya mau|aku mau|tolong|coba)(?![\p{L}\p{N}]))/iu,
  /^(?:on|in)\s+(?:the\s+)?((?:[\p{L}\p{N}'’-]+\s+){1,3}?(?:page|card|tab))\s*,?\s+(?=(?:please|we should|it should|can you|could you|i want)(?![\p{L}\p{N}]))/iu,
];
/** Where a long sentence turns to something else. */
const BREAK = /\s*[,;:](?=\s)|\s+,\s*|\s+(?:tapi|karena|lalu|daripada|supaya|agar|sehingga|namun|menurutku|but|because|instead of|so that)(?=\s)/giu;
/** A cut title ending on one of these reads as broken off. */
const DANGLING = /\s+(?:yang|dan|di|ke|untuk|dengan|dari|atau|the|a|of|to|and|with|that)$/iu;

const wordCount = (s: string): number => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** His words as plain text: no picture marks, pointing or quote lines, markdown signs, bullets or numbering. */
export function plainIdea(text: string): string {
  return withoutMarks(stripPointing(text))
    .split("\n")
    .filter((line) => !/^\s*(>|```)/.test(line))
    .map((line) => line
      .replace(/^\s*(?:(?:#{1,6}|[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s*)?)+/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|__|~~|`|(?<![\p{L}\p{N}])[*_]|[*_](?![\p{L}\p{N}])/gu, "")
      .replace(/\s+/g, " ")
      .trim())
    .filter(Boolean)
    .join("\n");
}

function withoutFiller(sentence: string, filler: RegExp, min: number): string {
  let kept = sentence;
  for (;;) {
    const next = kept.replace(filler, "");
    if (next === kept || wordCount(next) < min) return kept;
    kept = next;
  }
}

function atBreak(sentence: string, min: number): string {
  for (const m of sentence.matchAll(BREAK)) {
    const head = sentence.slice(0, m.index);
    if (wordCount(head) >= min) return head;
  }
  return sentence;
}

function trimmedEnd(cut: string): string {
  let kept = cut.replace(/[\s.,;:!-]+$/, "");
  while (DANGLING.test(kept)) kept = kept.replace(DANGLING, "").replace(/[\s.,;:!-]+$/, "");
  return kept;
}

function atWord(line: string): string {
  const chars = Array.from(line);
  if (chars.length <= IDEA_TITLE_MAX) return line;
  const head = chars.slice(0, IDEA_TITLE_MAX).join("");
  const space = head.lastIndexOf(" ");
  const cut = space > 0 ? head.slice(0, space) : chars.slice(0, IDEA_TITLE_MAX - 1).join("");
  return `${trimmedEnd(cut)}…`;
}

/** One sentence as a title, before the length limit. */
function shorten(sentence: string): string {
  const start = withoutFiller(sentence, FILLER, MIN_WORDS);
  let place = "", rest = start;
  for (const shape of PLACES) {
    const m = shape.exec(start);
    if (m) { place = m[1]!; rest = start.slice(m[0].length); break; }
  }
  const min = Math.max(1, MIN_WORDS - wordCount(place));
  if (place) rest = withoutFiller(rest, REST_FILLER, min);
  const head = atBreak(rest, min);
  const said = head === rest ? rest.replace(/[\s.,;:!]+$/, "") : trimmedEnd(head);
  return place ? `${place[0]!.toUpperCase()}${place.slice(1)}: ${said}` : said;
}

/** "" when the text says nothing (pictures only): the page names those. */
export function ideaTitle(text: string): string {
  const sentences = plainIdea(text).split(/(?<=[.!?])\s+|\n+/).filter((s) => wordCount(s) > 0);
  const first = sentences.find((s) => wordCount(s) >= MIN_WORDS) ?? sentences[0] ?? "";
  const line = atWord(shorten(first));
  const [head = "", ...rest] = Array.from(line);
  return head.toUpperCase() + rest.join("");
}

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** The text holds more than its title, so showing it under the title is worth the lines. */
export const saysMore = (text: string, title: string): boolean => letters(plainIdea(text)) !== letters(title);
