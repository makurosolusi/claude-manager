// What the Notes page shows, as plain functions: the list order, the dates, the tag counts, the templates and the action items of a body.
import { defaultTitle } from "../../notes/notes.templates.ts";
import { GLOBAL_PROJECT, type NoteMeta, type NoteTemplate } from "../../notes/notes.types.ts";
import { parseChecklist, type ChecklistItem } from "../../tasks/tasks.docs.parse.ts";

export interface TemplateChoice { id: NoteTemplate; label: string; hint: string }
/** The ways to start a note, in menu order. */
export const TEMPLATE_CHOICES: readonly TemplateChoice[] = [
  { id: "none", label: "Blank note", hint: "Start from nothing" },
  { id: "meeting", label: "Meeting", hint: "Attendees, agenda, decisions, action items" },
  { id: "idea", label: "Idea", hint: "The idea, why it matters, next step" },
  { id: "daily", label: "Daily", hint: "Plan for today, done, notes" },
];

/** Where the list looks: every project's notes, the global ones, or one project (a workspace root id). */
export type Scope = { kind: "all" } | { kind: "global" } | { kind: "project"; id: string };
export const scopeOf = (params: URLSearchParams): Scope => {
  const root = params.get("root");
  return params.get("scope") === "global" ? { kind: "global" } : root ? { kind: "project", id: root } : { kind: "all" };
};
/** The `project` of a list or create call for a scope; none = every project (list) or global (create). */
export const projectOf = (s: Scope): string | undefined => (s.kind === "project" ? s.id : s.kind === "global" ? GLOBAL_PROJECT : undefined);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Pinned notes first, then the most recently updated; the input is not changed. */
export function sortNotes<T extends Pick<NoteMeta, "pinned" | "updated">>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.updated) - Date.parse(a.updated));
}

/** "Just now", "5 min ago", "3 h ago", "Yesterday" or a short date: how long ago `iso` was, for the list. */
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = now - t;
  if (d < MINUTE) return "Just now";
  if (d < HOUR) return `${Math.floor(d / MINUTE)} min ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)} h ago`;
  if (d < 2 * DAY) return "Yesterday";
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** A full date and time for a tooltip. */
export const stamp = (iso: string): string => (Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toLocaleString());

/** Every tag of the notes with how many notes carry it, most used first. */
export function tagCounts(items: readonly Pick<NoteMeta, "tags">[]): { tag: string; count: number }[] {
  const n = new Map<string, number>();
  for (const i of items) for (const t of i.tags) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/** The tags typed in a comma- or space-separated box, lowercase, without `#` or repeats. */
export const parseTags = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((t) => t.replace(/^#+/, "").toLowerCase()).filter(Boolean))];

/** The checklist lines of a note body (the action items), each with its `(T-n)` once it is a task. */
export const actionItems = (body: string): ChecklistItem[] => parseChecklist(body.split("\n"));

/** The title a blank note is created with: shown as no title, so the first line of the body names it instead. */
const UNTITLED = defaultTitle("none", "");
/** What the list shows for a note with neither a title nor any text. */
export const EMPTY_NOTE = "Empty note";

/** One markdown line as plain text: no heading marks, bullets, checkboxes, quotes, emphasis, code ticks or link targets. */
const plain = (line: string): string => line
  .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s*)?|\d+[.)]\s+)/, "")
  .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
  .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/[*_`~]{1,3}/g, "")
  .trim();

/** The non-empty lines of an excerpt as plain text, each marked when it was a heading. */
function lines(excerpt: string | undefined): { text: string; heading: boolean }[] {
  return (excerpt ?? "").split("\n").filter((l) => !/^\s*([-*_]\s*){3,}$/.test(l))
    .map((l) => ({ text: plain(l), heading: /^\s*#{1,6}\s/.test(l) })).filter((l) => l.text);
}

/** True when the note has a title of its own (not empty, not the blank-note default). */
const ownTitle = (n: Pick<NoteMeta, "title">): boolean => !!n.title.trim() && n.title.trim() !== UNTITLED;

/** What the list shows as a note's name: its title, else the first line of its text, else "Empty note". */
export const titleOf = (n: Pick<NoteMeta, "title" | "excerpt">): string => (ownTitle(n) ? n.title.trim() : lines(n.excerpt)[0]?.text ?? EMPTY_NOTE);

/** The row preview: the text lines (headings left out, and the line already used as the title), joined; "" when nothing is left. */
export function previewOf(n: Pick<NoteMeta, "title" | "excerpt">): string {
  const all = lines(n.excerpt);
  return (ownTitle(n) ? all : all.slice(1)).filter((l) => !l.heading).map((l) => l.text).join(" ");
}

/** The tooltip of a row's time: when it changed and when it was written, in full. */
export const timesTitle = (n: Pick<NoteMeta, "created" | "updated">): string => `Updated ${stamp(n.updated)}\nCreated ${stamp(n.created)}`;

export type NoteGroup = "Pinned" | "Today" | "This week" | "Earlier";
const GROUPS: readonly NoteGroup[] = ["Pinned", "Today", "This week", "Earlier"];

/** The list in sections: Pinned, then by last change (Today since local midnight, This week the 6 days before, Earlier); empty sections are left out. */
export function groupNotes<T extends Pick<NoteMeta, "pinned" | "updated">>(items: readonly T[], now: number): { group: NoteGroup; items: T[] }[] {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const of = (n: T): NoteGroup => {
    if (n.pinned) return "Pinned";
    const t = Date.parse(n.updated);
    return t >= midnight ? "Today" : t >= midnight - 6 * DAY ? "This week" : "Earlier";
  };
  const sorted = sortNotes(items);
  return GROUPS.map((group) => ({ group, items: sorted.filter((n) => of(n) === group) })).filter((g) => g.items.length > 0);
}
