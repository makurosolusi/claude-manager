import { BRAIN_SECTIONS, BRAIN_TITLES, type BrainHistoryLine, type BrainItemSrc, type BrainListRow, type BrainSectionId } from "../../brain/brain.types.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

// The Memory page's pure logic: sorting and filtering projects, note text pieces, links and undo lookup.

/** `#/memory/_global`; a project key has no underscore, so it never collides. */
export const GLOBAL_KEY = "_global";
export type MemorySort = "recent" | "name" | "notes";
const SAY = words(
  {
    sort: { recent: "Recent", name: "Name", notes: "Most notes" },
    author: { owner: "You", update: "Manager", model: "Auto-summary" },
    section: BRAIN_TITLES,
    /** "3 tasks": the list's breakdown. */
    short: {
      goal: (n: number) => plural(n, "goal"), state: (n: number) => plural(n, "state note"), decisions: (n: number) => plural(n, "decision"), roadmap: (n: number) => plural(n, "next step"),
      tasks: (n: number) => plural(n, "task"), conventions: (n: number) => plural(n, "convention"), donts: (n: number) => plural(n, "don't"), risks: (n: number) => plural(n, "risk"),
    },
  },
  {
    sort: { recent: "Terbaru", name: "Nama", notes: "Catatan terbanyak" },
    author: { owner: "Anda", update: "Manager", model: "Ringkasan otomatis" },
    section: { goal: "Tujuan", state: "Keadaan sekarang", decisions: "Keputusan", roadmap: "Langkah berikutnya", tasks: "Tugas terbuka", conventions: "Kebiasaan", donts: "Larangan", risks: "Risiko" },
    short: {
      goal: (n) => `${fmtInt(n)} tujuan`, state: (n) => `${fmtInt(n)} catatan keadaan`, decisions: (n) => `${fmtInt(n)} keputusan`, roadmap: (n) => `${fmtInt(n)} langkah berikutnya`,
      tasks: (n) => `${fmtInt(n)} tugas`, conventions: (n) => `${fmtInt(n)} kebiasaan`, donts: (n) => `${fmtInt(n)} larangan`, risks: (n) => `${fmtInt(n)} risiko`,
    },
  },
);
export const sortLabel = (s: MemorySort): string => SAY().sort[s];
export const SORTS: readonly MemorySort[] = ["recent", "name", "notes"];
/** Who wrote a note, as the page says it. */
export const authorLabel = (a: BrainItemSrc): string => SAY().author[a];
/** A section's title in the language in use. */
export const sectionTitle = (s: BrainSectionId): string => SAY().section[s];

export const notesOf = (r: Pick<BrainListRow, "counts">) => BRAIN_SECTIONS.reduce((n, s) => n + (r.counts[s] ?? 0), 0);
export const worktreeNotes = (r: BrainListRow) => (r.worktrees ?? []).reduce((n, w) => n + notesOf(w), 0);
/** A row's label; a raw key is only a last resort for a row the server did not name. */
export const rowName = (r: BrainListRow) => r.name ?? r.key;

/** "4 tasks · 3 decisions · 1 risk": the biggest sections first, at most `max`. */
export function breakdown(r: Pick<BrainListRow, "counts">, max = 3): string {
  return BRAIN_SECTIONS.filter((s) => r.counts[s] > 0).sort((a, b) => r.counts[b] - r.counts[a]).slice(0, max)
    .map((s) => SAY().short[s](r.counts[s])).join(" · ");
}

/** Projects matching `q` (name or path), empty and folder-missing ones dropped when `hideEmpty`, in `sort` order. */
export function visibleRows(rows: readonly BrainListRow[], o: { q: string; sort: MemorySort; hideEmpty: boolean }): BrainListRow[] {
  const q = o.q.trim().toLowerCase();
  const kept = rows.filter((r) =>
    (!q || rowName(r).toLowerCase().includes(q) || (r.path ?? "").toLowerCase().includes(q))
    && (!o.hideEmpty || (!r.missing && notesOf(r) + worktreeNotes(r) > 0)));
  const by: Record<MemorySort, (a: BrainListRow, b: BrainListRow) => number> = {
    recent: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    name: (a, b) => rowName(a).localeCompare(rowName(b)),
    notes: (a, b) => notesOf(b) - notesOf(a) || b.updatedAt.localeCompare(a.updatedAt),
  };
  return kept.sort(by[o.sort]);
}

/** Keys the page may open by itself, best first: the project worked in last, else Global; then what only a remembered pick reaches. */
export function openOrder(rows: readonly BrainListRow[]): string[] {
  if (!rows.length) return [];
  const recent = visibleRows(rows, { q: "", sort: "recent", hideEmpty: true }).map((r) => r.key);
  return [...recent, GLOBAL_KEY, ...rows.flatMap((r) => [r.key, ...(r.worktrees ?? []).map((w) => w.key)])];
}

/** A decision stores its reason as "<text>: why <reason>"; this splits it back. */
export function splitWhy(text: string): { text: string; why?: string } {
  const at = text.lastIndexOf(": why ");
  return at > 0 ? { text: text.slice(0, at), why: text.slice(at + ": why ".length) } : { text };
}

/** `text` cut into plain and matching pieces for every word of `q` (case ignored), for `<mark>`. */
export function highlight(text: string, q: string): { text: string; hit: boolean }[] {
  const words = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return [{ text, hit: false }];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "giu");
  return text.split(re).filter(Boolean).map((t) => ({ text: t, hit: words.includes(t.toLowerCase()) }));
}

/** Deep link to a project (or Global), optionally a section and a note in it. */
export const memoryHref = (key?: string | null, at: { s?: string | undefined; n?: string | undefined } = {}) =>
  hashHref(key ? `/memory/${encodeURIComponent(key)}` : "/memory", { s: at.s, n: at.n });

/** The history line that removed or finished note `id` (newest first), so its Undo can be offered. */
export const lineThatRemoved = (lines: readonly BrainHistoryLine[], id: string): BrainHistoryLine | undefined =>
  lines.find((l) => l.inverse?.length && l.ops.some((op) => (op.op === "remove" || op.op === "done") && op.id === id));

/** True while focus is in a field, so single-key shortcuts (`/`, `n`, arrows) leave the typing alone. */
export const isTyping = (t: EventTarget | null): boolean =>
  typeof HTMLElement !== "undefined" && t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/** Archived notes shown at first, and added per Show more (also the server's default page). */
export const ARCHIVE_STEP = 100;
