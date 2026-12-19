import { slugOf } from "../tasks/tasks.docs.parse.ts";
import { cleanAuthor } from "./notes.author.ts";
import { NOTE_TAG_MAX, NOTE_TAGS_MAX, NOTE_TEMPLATES, type NoteTemplate } from "./notes.types.ts";

// A note file: `key: value` front matter between `---` lines (id, title, template, tags, pinned, created, updated,
// created_by, updated_by), then markdown.
// Pure and node-free. The checklist and decision lines are read out of the body here.

export interface NoteHeader {
  id: string;
  title: string;
  template: NoteTemplate;
  tags: string[];
  pinned: boolean;
  created: string;
  updated: string;
  /** `created_by` / `updated_by` in the file (notes.author.ts); written only when known. */
  createdBy?: string;
  updatedBy?: string;
}

const KEY_RE = /^([a-z][a-z0-9_-]*):[ \t]*(.*)$/;
const one = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();

/** Tags as stored: lowercase, trimmed, no commas, unique, bounded. */
export function cleanTags(tags: readonly string[]): string[] {
  const out = tags.map((t) => one(t).toLowerCase().replace(/,/g, " ").replace(/\s+/g, "-").slice(0, NOTE_TAG_MAX)).filter(Boolean);
  return [...new Set(out)].slice(0, NOTE_TAGS_MAX);
}

/** The file text for a header and a body. */
export function renderNote(h: NoteHeader, body: string): string {
  const lines = [`id: ${h.id}`, `title: ${one(h.title)}`, `template: ${h.template}`, `tags: ${h.tags.join(", ")}`, `pinned: ${h.pinned}`, `created: ${h.created}`, `updated: ${h.updated}`];
  const createdBy = cleanAuthor(h.createdBy);
  const updatedBy = cleanAuthor(h.updatedBy);
  if (createdBy) lines.push(`created_by: ${createdBy}`);
  if (updatedBy) lines.push(`updated_by: ${updatedBy}`);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

/** The header and body of a note file; null when it has no front matter or no id. */
export function parseNote(text: string): { header: NoteHeader; body: string } | null {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return null;
  const raw: Record<string, string> = {};
  for (const l of lines.slice(1, end)) {
    const m = KEY_RE.exec(l);
    if (m) raw[m[1]!] = m[2]!.trim();
  }
  if (!raw.id) return null;
  const template = NOTE_TEMPLATES.find((t) => t === raw.template) ?? "none";
  const header: NoteHeader = {
    id: raw.id, title: raw.title ?? "", template, tags: cleanTags((raw.tags ?? "").split(",")), pinned: raw.pinned === "true",
    created: raw.created ?? "", updated: raw.updated ?? raw.created ?? "",
  };
  const createdBy = cleanAuthor(raw.created_by);
  const updatedBy = cleanAuthor(raw.updated_by);
  if (createdBy) header.createdBy = createdBy;
  if (updatedBy) header.updatedBy = updatedBy;
  return { header, body: lines.slice(end + 1).join("\n") };
}

/** The file name of a new note: `<yyyy-mm-dd>-<slug>.md`, the id's start when the title has no letters or digits. */
export const fileNameOf = (title: string, id: string, now: Date): string => `${now.toISOString().slice(0, 10)}-${slugOf(title) || id.slice(0, 8)}.md`;

const DECISIONS_HEADING = /^##\s+Decisions\s*$/i;
const BULLET = /^\s*[-*]\s+(?!\[[ xX]\])(.+?)\s*$/;

/** The bullets under `## Decisions` (checklist lines excluded); repeated texts get a `-2`, `-3` suffix so every key is unique. */
export function decisionsOf(text: string): { key: string; text: string }[] {
  const lines = text.split("\n");
  const from = lines.findIndex((l) => DECISIONS_HEADING.test(l));
  if (from < 0) return [];
  const out: { key: string; text: string }[] = [];
  const seen = new Map<string, number>();
  for (const l of lines.slice(from + 1)) {
    if (/^#{1,2}\s/.test(l)) break;
    const m = BULLET.exec(l);
    if (!m) continue;
    const base = slugOf(m[1]!) || "decision";
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ key: n === 1 ? base : `${base}-${n}`, text: m[1]! });
  }
  return out;
}
