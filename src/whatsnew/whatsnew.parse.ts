import { CATEGORIES, fragmentCategory, fragmentLine, HIGHLIGHT_MARK, type Fragment } from "./whatsnew.fragment.ts";
import type { NoteCategory, NoteItem, Release } from "./whatsnew.types.ts";

// CHANGELOG.md and changes/*.md to release notes (docs/whatsnew.md). Lenient by design: an odd line is skipped, never
// fatal, because the file is hand-written and every build parses it. Only a malformed fragment throws (the check catches it).

/** Highlights pinned per release; later highlight marks in the same release are ignored. */
export const MAX_HIGHLIGHTS = 3;
const ID_LENGTH = 12;

const VERSION_HEADING = /^## \[(\d+\.\d+\.\d+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?/;
const UNRELEASED_HEADING = /^## \[Unreleased\]/i;
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const JUMP_LINK = /\[([^\]]+)\]\((#\/[^)\s]*)\)/g;
const SAFE_MEDIA = /^[\w-]+(\.[\w-]+)*$/;

/** The category of a `### Heading` by its first word; unknown headings count as improvements. */
export function headingCategory(heading: string): NoteCategory {
  const word = heading.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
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

/** Splits a bullet's text into title and body: `**Lead.** rest`, else the first sentence. */
function titleAndBody(text: string): { title: string; body: string } {
  const bold = /^\*\*(.+?)\*\*(.*)$/s.exec(text);
  if (bold) return { title: plain(bold[1]!).replace(/[.:]$/, ""), body: tidy(bold[2]!) };
  const end = /[.!?](\s+|$)/.exec(text);
  if (!end) return { title: plain(text), body: "" };
  return { title: plain(text.slice(0, end.index)), body: tidy(text.slice(end.index + end[0].length)) };
}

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
  const links: NoteItem["links"] = [];
  text = text.replace(JUMP_LINK, (_m, label: string, href: string) => { links.push({ label: plain(label), href }); return " "; });
  const [first = "", ...rest] = text.split("\n");
  let line = tidy(first);
  if (/^(\*\*)?Breaking\b/i.test(line)) {
    category = "breaking";
    line = line.replace(/^\*\*Breaking:?\*\*\s*/i, "").replace(/^(\*\*)?Breaking:?\s*/i, "$1");
  }
  const { title, body } = titleAndBody(line);
  if (!title) return null;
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
  let category: NoteCategory = "improved";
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
    else if (line.startsWith("- ") || line.startsWith("* ")) current.raw.push({ text: line.slice(2), category });
    else if (/^\s+\S/.test(line) && current.raw.length) current.raw[current.raw.length - 1]!.text += `\n${line.trim()}`;
  }
  flush();
  return releases;
}
