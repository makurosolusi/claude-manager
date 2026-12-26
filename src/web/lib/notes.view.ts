// What the Notes page shows, as plain functions: the list order, the dates, the tag counts, the templates and the action items of a body.
import { currentLang, words } from "../../lang/lang.ts";
import { defaultTitle } from "../../notes/notes.templates.ts";
import type { RecBrief } from "../../notes/notes.rec.types.ts";
import { GLOBAL_PROJECT, NOTE_AUTHOR_KINDS, NOTE_KINDS, type NoteAuthorKind, type NoteFacets, type NoteHeard, type NoteKind, type NoteMeta, type NoteTemplate } from "../../notes/notes.types.ts";
import { parseChecklist, type ChecklistItem } from "../../tasks/tasks.docs.parse.ts";
import { fmtRecTime } from "./rec.cut.ts";
import type { WorkspaceRoot } from "./workspace.client.ts";

export interface TemplateChoice { id: NoteTemplate; label: string; hint: string }
/** What the list shows for a note with neither a title nor any text. */
export const EMPTY_NOTE = "Empty note";

const SAY = words(
  {
    none: "Blank note", noneHint: "Start from nothing", meeting: "Meeting", meetingHint: "Attendees, agenda, decisions, action items",
    idea: "Idea", ideaHint: "The idea, why it matters, next step", daily: "Daily", dailyHint: "Plan for today, done, notes",
    justNow: "Just now", minsAgo: (n: number) => `${n} min ago`, hoursAgo: (n: number) => `${n} h ago`, yesterday: "Yesterday", today: "Today",
    empty: EMPTY_NOTE, updated: (at: string) => `Updated ${at}`, created: (at: string) => `Created ${at}`,
    kind: { recording: "Recordings", voice: "Voice", text: "Text" } satisfies Record<NoteKind, string>,
    global: "Global", pinned: "Pinned", noDate: "No date", thisWeek: "This week", noTag: "No tag",
    recording: "Recording now", paused: "Recording paused", writing: "Writing the text…", summarising: "Writing the summary…", held: "Text not written yet", waiting: "Waiting to write the text",
  },
  {
    none: "Catatan kosong", noneHint: "Mulai dari nol", meeting: "Rapat", meetingHint: "Peserta, agenda, keputusan, tindak lanjut",
    idea: "Ide", ideaHint: "Idenya, mengapa penting, langkah berikutnya", daily: "Harian", dailyHint: "Rencana hari ini, yang selesai, catatan",
    justNow: "Baru saja", minsAgo: (n) => `${n} mnt lalu`, hoursAgo: (n) => `${n} jam lalu`, yesterday: "Kemarin", today: "Hari ini",
    empty: "Catatan kosong", updated: (at) => `Diubah ${at}`, created: (at) => `Dibuat ${at}`,
    kind: { recording: "Rekaman", voice: "Suara", text: "Teks" },
    global: "Umum", pinned: "Disematkan", noDate: "Tanpa tanggal", thisWeek: "Minggu ini", noTag: "Tanpa tag",
    recording: "Sedang merekam", paused: "Rekaman dijeda", writing: "Menulis teks…", summarising: "Menulis ringkasan…", held: "Teks belum ditulis", waiting: "Menunggu menulis teks",
  },
);
/** The locale of a date: Indonesian, else what the English page always used. */
const localeOf = (english?: string): string | undefined => (currentLang() === "id" ? "id-ID" : english);

/** The ways to start a note, in menu order. */
export const templateChoices = (): readonly TemplateChoice[] => {
  const t = SAY();
  return [
    { id: "none", label: t.none, hint: t.noneHint },
    { id: "meeting", label: t.meeting, hint: t.meetingHint },
    { id: "idea", label: t.idea, hint: t.ideaHint },
    { id: "daily", label: t.daily, hint: t.dailyHint },
  ];
};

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
  const say = SAY();
  if (d < MINUTE) return say.justNow;
  if (d < HOUR) return say.minsAgo(Math.floor(d / MINUTE));
  if (d < DAY) return say.hoursAgo(Math.floor(d / HOUR));
  if (d < 2 * DAY) return say.yesterday;
  return new Date(t).toLocaleDateString(localeOf(),{ day: "numeric", month: "short", year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** A full date and time for a tooltip. */
export const stamp = (iso: string): string => (Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toLocaleString(localeOf()));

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
/** One markdown line as plain text: no heading marks, bullets, checkboxes, quotes, emphasis, code ticks or link targets. */
const plain = (line: string): string => line
  .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+(\[[ xX]\]\s*)?|\d+[.)]\s+)/, "")
  .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
  .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/[*_`~]{1,3}/g, "")
  .trim();

/** A table row as its cells side by side; the `| --- |` row under the head says nothing. */
const cells = (line: string): string =>
  (!/^\s*\|/.test(line) ? line : /^[\s|:-]+$/.test(line) ? "" : line.split("|").map((c) => c.trim()).filter(Boolean).join(", "));

/** The non-empty lines of an excerpt as plain text, each marked when it was a heading. */
function lines(excerpt: string | undefined): { text: string; heading: boolean }[] {
  return (excerpt ?? "").split("\n").filter((l) => !/^\s*([-*_]\s*){3,}$/.test(l))
    .map((l) => ({ text: plain(cells(l)), heading: /^\s*#{1,6}\s/.test(l) })).filter((l) => l.text);
}

/** True when the note has a title of its own (not empty, not the blank-note default). */
const ownTitle = (n: Pick<NoteMeta, "title">): boolean => !!n.title.trim() && n.title.trim() !== UNTITLED;

/** What the list shows as a note's name: its title, else the first line of its text, else "Empty note". */
export const titleOf = (n: Pick<NoteMeta, "title" | "excerpt">): string => (ownTitle(n) ? n.title.trim() : lines(n.excerpt)[0]?.text ?? SAY().empty);

/** The row preview: the text lines (headings left out, and the line already used as the title), joined; "" when nothing is left. */
export function previewOf(n: Pick<NoteMeta, "title" | "excerpt">): string {
  const all = lines(n.excerpt);
  return (ownTitle(n) ? all : all.slice(1)).filter((l) => !l.heading).map((l) => l.text).join(" ");
}

// ---- A search hit in what was said

/** Without case and accents, as the host's search compares (notes.heard.ts). */
const fold = (s: string): string => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** `text` cut into parts, the start of each word that begins with a word of `q` marked. */
export function heardParts(text: string, q: string): { text: string; hit: boolean }[] {
  // Longest first, so the longer of two search words marks its whole length.
  const words = (q.normalize("NFC").match(/[\p{L}\p{N}_]+/gu) ?? []).map(fold).filter(Boolean).sort((a, b) => b.length - a.length);
  const parts: { text: string; hit: boolean }[] = [];
  let done = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}\p{M}_]+/gu)) {
    const word = words.find((w) => fold(m[0]).startsWith(w));
    if (!word) continue;
    // Folding changes lengths (an accent may be its own character): take characters of the text until they cover the word.
    let end = 0;
    for (const c of m[0]) { if (fold(m[0].slice(0, end)).length >= word.length) break; end += c.length; }
    while (/^\p{M}/u.test(m[0].slice(end))) end++;
    if (m.index > done) parts.push({ text: text.slice(done, m.index), hit: false });
    parts.push({ text: m[0].slice(0, end), hit: true });
    done = m.index + end;
  }
  if (done < text.length) parts.push({ text: text.slice(done), hit: false });
  return parts;
}

/** The address of a hit's line: "12" is segment 12 of the recording, "v2" passage 2 of what was spoken into the note. A note can have both. */
export const lineOf = (h: NoteHeard): string => `${h.in === "voice" ? "v" : ""}${h.n}`;
/** The line a link opens a note at (`?at=`), as `lineOf` writes it. */
export function atOf(params: URLSearchParams): string | undefined {
  const at = params.get("at") ?? "";
  return /^v?[1-9]\d*$/.test(at) ? at : undefined;
}
/** Asks an open note to go to a line; the same line in a new object goes there again. */
export interface NoteAt { line: string }

/** Ids by last change, newest first; pins don't count. */
export const newestFirst = (items: readonly Pick<NoteMeta, "id" | "updated">[]): string[] => [...items].sort((a, b) => b.updated.localeCompare(a.updated)).map((n) => n.id);

/** The tooltip of a row's time: when it changed and when it was written, in full. */
export const timesTitle = (n: Pick<NoteMeta, "created" | "updated">): string => `${SAY().updated(stamp(n.updated))}\n${SAY().created(stamp(n.created))}`;

/** What a note is; a host from before kinds only says which notes have a recording. */
export const kindOf = (n: Pick<NoteMeta, "kind" | "recording">): NoteKind => n.kind ?? (n.recording ? "recording" : "text");
/** The name of a kind as a filter and as a group. */
export const kindLabel = (k: NoteKind): string => SAY().kind[k];

// ---- Projects: a note carries the project's key, the page knows folders (paths, or `~/…` in privacy mode).

/** A folder or a key as the key without the home folder, so `/Users/me/Projects/x`, `~/Projects/x` and `-Users-me-Projects-x` are the same project. */
export const projectSlug = (idOrKey: string): string => idOrKey.replace(/^~\//, "").replace(/[^a-zA-Z0-9]/g, "-").replace(/^-(Users|home)-[^-]+-/, "");
/** The usual places projects are kept, at the start of a key. */
const CONTAINER_RE = /^(Projects|Documents|Developer|Desktop|code|dev|src|repos|work)-/i;
/** The names Memory lists its projects by ("Projects/acme-web"), by slug: the server reads them from the folders that exist. */
const memoryNames = new Map<string, string>();
export function learnProjectNames(rows: readonly { key: string; name?: string; worktrees?: readonly { key: string }[] }[]): void {
  for (const r of rows) {
    if (!r.name) continue;
    for (const key of [r.key, ...(r.worktrees ?? []).map((w) => w.key)]) memoryNames.set(projectSlug(key), r.name);
  }
}
/** A folder nobody named: what follows the usual project folder, so a key outside home is never shown raw. */
const readable = (slug: string): string =>
  slug.startsWith("-") ? /^.*-(?:Projects|Documents|Developer|Desktop|code|dev|src|repos|work)-(.+)$/i.exec(slug)?.[1] ?? slug.replace(/^-+/, "") : slug.replace(CONTAINER_RE, "");

/** Names a note's project after its folder: the open folder's name, else the one Memory uses, else the end of its key. */
export function projectNamer(roots: readonly Pick<WorkspaceRoot, "id" | "name">[]): (project: string) => string {
  const names = new Map(roots.map((r) => [projectSlug(r.id), r.name]));
  return (project) => (project === GLOBAL_PROJECT ? SAY().global : names.get(projectSlug(project)) ?? memoryNames.get(projectSlug(project)) ?? readable(projectSlug(project)));
}

export interface ProjectOption { id: string; name: string; count?: number }
/** The projects to pick from: the open folders and every project with matching notes, most notes first. `count` is missing when the host sends no facets. */
export function projectOptions(roots: readonly Pick<WorkspaceRoot, "id" | "name" | "path_display">[], facets: NoteFacets | undefined, scope: Scope): ProjectOption[] {
  const nameOf = projectNamer(roots);
  const options = new Map<string, ProjectOption>();
  const twice = (name: string) => roots.filter((r) => r.name === name).length > 1;
  for (const r of roots) options.set(projectSlug(r.id), { id: r.id, name: twice(r.name) ? r.path_display : r.name, count: facets ? 0 : undefined });
  for (const f of facets?.projects ?? []) {
    if (f.project === GLOBAL_PROJECT) continue;
    const slug = projectSlug(f.project);
    options.set(slug, { ...(options.get(slug) ?? { id: f.project, name: nameOf(f.project) }), count: f.count });
  }
  if (scope.kind === "project" && !options.has(projectSlug(scope.id))) options.set(projectSlug(scope.id), { id: scope.id, name: nameOf(scope.id), count: facets ? 0 : undefined });
  return [...options.values()].sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name));
}

// ---- Filters

/** Everything that narrows the list. */
export interface NoteFilter { scope: Scope; kind: NoteKind | null; tag: string | null; by: NoteAuthorKind | null; author: string | null; q: string }
export const NO_FILTER: NoteFilter = { scope: { kind: "all" }, kind: null, tag: null, by: null, author: null, q: "" };

/** The filters of a link (`?kind=voice&tag=work&q=…`); an unknown kind or `by` is ignored. */
export function filterOf(params: URLSearchParams): NoteFilter {
  const kind = params.get("kind"), by = params.get("by");
  return {
    scope: scopeOf(params), kind: NOTE_KINDS.find((k) => k === kind) ?? null, tag: params.get("tag") || null,
    by: NOTE_AUTHOR_KINDS.find((k) => k === by) ?? null, author: params.get("author") || null, q: params.get("q") ?? "",
  };
}
/** The link params of the filters; one that is off is undefined, so it leaves the URL. */
export const filterParams = (f: NoteFilter): Record<string, string | undefined> => ({
  root: f.scope.kind === "project" ? f.scope.id : undefined, scope: f.scope.kind === "global" ? "global" : undefined,
  kind: f.kind ?? undefined, tag: f.tag ?? undefined, by: f.by ?? undefined, author: f.author ?? undefined, q: f.q || undefined,
});
/** True when something hides notes. */
export const isFiltered = (f: NoteFilter): boolean => Object.values(filterParams(f)).some(Boolean);

// ---- Groups

export const GROUP_BYS = ["date", "kind", "tag", "project"] as const;
export type GroupBy = (typeof GROUP_BYS)[number];
/** `key`: stable over days and languages, so a closed group stays closed. */
export interface NoteGroup<T> { key: string; title: string; items: T[] }
type Grouped = Pick<NoteMeta, "pinned" | "updated" | "tags" | "project" | "kind" | "recording">;

const daysBefore = (now: number, days: number): number => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - days).getTime(); };
const two = (n: number) => String(n).padStart(2, "0");

function dateGroup(n: Pick<NoteMeta, "pinned" | "updated">, now: number): { key: string; title: string } {
  const say = SAY();
  if (n.pinned) return { key: "pinned", title: say.pinned };
  const t = Date.parse(n.updated);
  if (Number.isNaN(t)) return { key: "undated", title: say.noDate };
  if (t >= daysBefore(now, 0)) return { key: "today", title: say.today };
  if (t >= daysBefore(now, 1)) return { key: "yesterday", title: say.yesterday };
  if (t >= daysBefore(now, 6)) return { key: "week", title: say.thisWeek };
  const d = new Date(t);
  return { key: `${d.getFullYear()}-${two(d.getMonth() + 1)}`, title: d.toLocaleDateString(localeOf("en-US"),{ month: "long", year: "numeric" }) };
}

/**
 * The whole list in groups. By date (last change): Pinned, Today, Yesterday, This week (the 6 days before today), then months. By kind, tag
 * (a note's first one; untagged last) or project (biggest first, Global last): pinned notes lead their group. Empty groups are left out.
 */
export function groupNotes<T extends Grouped>(items: readonly T[], now: number, by: GroupBy = "date", nameOf: (project: string) => string = projectNamer([])): NoteGroup<T>[] {
  const of = (n: T): { key: string; title: string } => {
    if (by === "kind") { const k = kindOf(n); return { key: k, title: kindLabel(k) }; }
    if (by === "tag") return n.tags[0] ? { key: `#${n.tags[0]}`, title: `#${n.tags[0]}` } : { key: "", title: SAY().noTag };
    if (by === "project") return { key: n.project, title: nameOf(n.project) };
    return dateGroup(n, now);
  };
  const groups = new Map<string, NoteGroup<T>>();
  for (const n of sortNotes(items)) {
    const { key, title } = of(n);
    const g = groups.get(key);
    if (g) g.items.push(n); else groups.set(key, { key, title, items: [n] });
  }
  const all = [...groups.values()];
  if (by === "date") return all; // already newest first, pinned on top
  if (by === "kind") return NOTE_KINDS.flatMap((k) => groups.get(k) ?? []);
  const last = (g: NoteGroup<T>) => Number(g.key === "" || g.key === GLOBAL_PROJECT);
  return all.sort((a, b) => last(a) - last(b) || b.items.length - a.items.length || a.title.localeCompare(b.title));
}

/** What to draw when `shown` rows are revealed: every group keeps its full `items` (for its count), `rows` are the ones to render, none in a closed group. `left`: rows still hidden behind Show more. */
export function cutGroups<T>(groups: readonly NoteGroup<T>[], closed: (key: string) => boolean, shown: number): { groups: (NoteGroup<T> & { open: boolean; rows: T[] })[]; left: number } {
  let room = shown, left = 0;
  const out: (NoteGroup<T> & { open: boolean; rows: T[] })[] = [];
  for (const g of groups) {
    const open = !closed(g.key);
    if (open) {
      const rows = g.items.slice(0, room);
      room -= rows.length;
      left += g.items.length - rows.length;
      if (rows.length) out.push({ ...g, open, rows });
    } else if (left === 0) out.push({ ...g, open, rows: [] });
  }
  return { groups: out, left };
}

/** The time at the end of a row, by the calendar like the groups: "5 min ago" today, "Yesterday" (the clock time where the header already says it), "Mon", then a date. */
export function rowTime(iso: string, now: number, underYesterday = false): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  if (t >= daysBefore(now, 0)) return ago(iso, now);
  if (t >= daysBefore(now, 1)) return underYesterday ? new Date(t).toLocaleTimeString(localeOf(), { hour: "2-digit", minute: "2-digit" }) : SAY().yesterday;
  if (t >= daysBefore(now, 6)) return new Date(t).toLocaleDateString(localeOf("en-US"), { weekday: "short" });
  return new Date(t).toLocaleDateString(localeOf(),{ day: "numeric", month: "short", year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

/** What a row says of its recording: the length, or what is happening to it now. */
export function recordingWords(r: RecBrief): string {
  const say = SAY();
  const now: Partial<Record<RecBrief["state"], string>> = {
    recording: say.recording, paused: say.paused, writing: say.writing, summarising: say.summarising, held: say.held, waiting: say.waiting,
  };
  return now[r.state] ?? fmtRecTime(r.seconds * 1000);
}
