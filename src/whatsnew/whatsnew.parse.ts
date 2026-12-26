import { CATEGORIES, fragmentCategory, fragmentLine, HIGHLIGHT_MARK, type Fragment } from "./whatsnew.fragment.ts";
import { JUMP_LINK, unlink, type NoteCategory, type NoteItem, type Release } from "./whatsnew.types.ts";

// CHANGELOG.md and changes/*.md to release notes (docs/whatsnew.md). Lenient by design: an odd line is skipped, never
// fatal, because the file is hand-written and every build parses it. parseFragment throws on a malformed fragment; the
// notes skip it with a warning (whatsnew.source.ts), and the fragment test and release preconditions refuse it.

/** Highlights pinned per release; later highlight marks in the same release are ignored. */
export const MAX_HIGHLIGHTS = 3;
const ID_LENGTH = 12;

const VERSION_HEADING = /^## \[(\d+\.\d+\.\d+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?/;
const UNRELEASED_HEADING = /^## \[Unreleased\]/i;
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const SAFE_MEDIA = /^[\w-]+(\.[\w-]+)*$/;
const OTHER_LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
/** Longest title; a longer one is cut at a word and ends in an ellipsis (the full text then goes to the body). */
export const MAX_TITLE = 80;
/** Longest line of one sentence, without a link, that is shown whole as the title. */
export const MAX_ONE_LINE = 300;
// Sections that describe caveats, not changes: their bullets are left out of the notes.
const SKIPPED_HEADINGS = new Set(["known", "notes", "note"]);

/** The category of a `### Heading` by its first word; null for caveat sections (Known limits, Notes); other unknown ones are improvements. */
export function headingCategory(heading: string): NoteCategory | null {
  const word = heading.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (SKIPPED_HEADINGS.has(word)) return null;
  if (word === "added" || word === "new") return "new";
  if (word === "fixed" || word === "security") return "fixed";
  if (word === "removed" || word === "deprecated" || word === "breaking") return "breaking";
  return "improved";
}

/** Stable id of an item: sha256 of its whitespace-normalised text, first 12 hex characters. */
export function itemId(text: string): string {
  return new Bun.CryptoHasher("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, ID_LENGTH);
}

const tidy = (s: string) => s.replace(/[ \t]+/g, " ").replace(/^[\s,;:.]+/, "").trim();
const plain = (s: string) => s.replace(/\*\*|__|`/g, "").trim();

/** "Open X" stays on a link that closes the line after a full stop; inside a sentence the link is just the page's name. */
const pageNames = (text: string): string =>
  text.replace(JUMP_LINK, (link: string, label: string, href: string, at: number) => {
    const before = plain(text.slice(0, at).replace(JUMP_LINK, ""));
    const after = text.slice(at + link.length).replace(JUMP_LINK, "").replace(/[\s.,;:]/g, "");
    return /[.!?]$/.test(before) && !after ? link : `[${label.replace(/^Open /, "")}](${href})`;
  });

/**
 * Splits a bullet's text into title and body. A leading bold run is the title when it stands alone (`**Lead.** rest`,
 * `**Lead**, rest`); a bold word inside a sentence (`**⌘K** finds…`) is not. Otherwise the first sentence is the title.
 * A title over MAX_TITLE is cut with an ellipsis and the body keeps the whole text; a line that is only one sentence stays
 * whole up to MAX_ONE_LINE, so it is not shown twice. Lengths count a jump link as its words; a cut title has no links
 * (the body has them).
 */
function titleAndBody(text: string): { title: string; body: string } {
  const bold = /^\*\*(.+?)\*\*(.*)$/s.exec(text);
  let split: { title: string; body: string };
  if (bold && (/[.:!?]$/.test(bold[1]!) || /^\s*([,;:.!?(—–-]|$)/.test(bold[2]!.replace(JUMP_LINK, "")))) {
    split = { title: plain(bold[1]!).replace(/[.:]$/, ""), body: tidy(bold[2]!) };
  } else {
    const end = /[.!?](\s+|$)/.exec(text);
    split = end ? { title: plain(text.slice(0, end.index)), body: tidy(text.slice(end.index + end[0].length)) } : { title: plain(text), body: "" };
  }
  // A body that is only jump links ("Sentence. [Open X](#/x)") leaves the line one sentence.
  const oneLine = !tidy(split.body.replace(JUMP_LINK, "")) && !/\]\(https:/i.test(text);
  const title = unlink(split.title);
  if (title.length <= (oneLine ? MAX_ONE_LINE : MAX_TITLE)) return split;
  const cut = title.slice(0, MAX_TITLE - 1);
  return { title: `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : cut.length).replace(/[\s,;:]+$/, "")}…`, body: tidy(text) };
}

/** Keeps `[text](https://…)` and jump links; any other target (http, relative, mailto) leaves only its text. */
const linksKept = (s: string) => s.replace(OTHER_LINK, (m, label: string, href: string) => (/^(https:\/\/|#\/)/i.test(href) ? m : label));

/** One bullet (its first line plus nested lines) to an item; `category` comes from its heading or fragment name. */
export function parseItem(raw: string, category: NoteCategory): NoteItem | null {
  let text = raw.trim();
  if (!text) return null;
  const highlight = text.includes(HIGHLIGHT_MARK);
  text = text.split(HIGHLIGHT_MARK).join(" ");
  let image: string | undefined;
  text = text.replace(IMAGE, (_m, _alt: string, src: string) => {
    const name = src.split("/").pop() ?? "";
    if (!image && !/^[a-z]+:/i.test(src) && SAFE_MEDIA.test(name)) image = name;
    return " ";
  });
  text = pageNames(text);
  const links: NoteItem["links"] = [...text.matchAll(JUMP_LINK)].map((m) => ({ label: plain(m[1]!), href: m[2]! }));
  text = linksKept(text);
  const [first = "", ...rest] = text.split("\n");
  let line = tidy(first);
  if (/^(\*\*)?Breaking\b/i.test(line)) {
    category = "breaking";
    line = line.replace(/^\*\*Breaking:?\*\*\s*/i, "").replace(/^(\*\*)?Breaking:?\s*/i, "$1");
  }
  const { title, body } = titleAndBody(line);
  // A line of links alone says nothing about the change.
  if (!title || !tidy(line.replace(JUMP_LINK, ""))) return null;
  const nested = rest.map((l) => l.trim()).filter(Boolean).join("\n");
  return {
    id: itemId(raw), category, title,
    body: [body, nested].filter(Boolean).join("\n").trim(),
    highlight, links, ...(image ? { image } : {}),
  };
}

/** A fragment file to an item; throws naming the file when its name or content is malformed. */
export function parseFragment(f: Fragment): NoteItem {
  const category = fragmentCategory(f.name);
  if (!category) throw new Error(`changes/${f.name}: not a fragment name, expected <slug>.<new|improved|fixed|breaking>.md`);
  const item = parseItem(fragmentLine(f), category);
  if (!item) throw new Error(`changes/${f.name}: the line has no text to show`);
  return item;
}

/** Orders items by category (repeated headings merge), keeps the first of any duplicate, and pins at most MAX_HIGHLIGHTS. */
export function finishItems(items: NoteItem[]): NoteItem[] {
  const seen = new Set<string>();
  let pinned = 0;
  return items
    .filter((i) => !seen.has(i.id) && seen.add(i.id))
    .map((i) => (i.highlight && ++pinned > MAX_HIGHLIGHTS ? { ...i, highlight: false } : i))
    .sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category));
}

/** Parses CHANGELOG.md into releases in file order: `## [Unreleased]` (date null) and `## [x.y.z] - date` sections. */
export function parseChangelog(md: string): Release[] {
  const releases: Release[] = [];
  let current: { release: Release; raw: { text: string; category: NoteCategory }[] } | null = null;
  let category: NoteCategory | null = "improved"; // null: inside a skipped caveat section
  const flush = () => {
    if (!current) return;
    const items = current.raw.map((r) => parseItem(r.text, r.category)).filter((i): i is NoteItem => i !== null);
    releases.push({ ...current.release, items: finishItems(items) });
  };
  for (const line of md.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      flush();
      const v = VERSION_HEADING.exec(line);
      current = v ? { release: { version: v[1]!, date: v[2] ?? null, items: [] }, raw: [] }
        : UNRELEASED_HEADING.test(line) ? { release: { version: null, date: null, items: [] }, raw: [] } : null;
      category = "improved";
    } else if (!current) continue;
    else if (line.startsWith("### ")) category = headingCategory(line.slice(4));
    else if (category === null) continue;
    else if (line.startsWith("- ") || line.startsWith("* ")) current.raw.push({ text: line.slice(2), category });
    else if (/^\s+\S/.test(line) && current.raw.length) current.raw[current.raw.length - 1]!.text += `\n${line.trim()}`;
  }
  flush();
  return releases;
}
