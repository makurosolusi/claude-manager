import { BRAIN_SECTIONS, type BrainHistoryLine, type BrainItemSrc, type BrainListRow, type BrainSectionId } from "../../brain/brain.types.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { plural } from "@/lib/format.ts";

// The Memory page's pure logic: sorting and filtering projects, note text pieces, links and undo lookup.

/** `#/memory/_global`; a project key has no underscore, so it never collides. */
export const GLOBAL_KEY = "_global";
export type MemorySort = "recent" | "name" | "notes";
export const SORT_LABEL: Record<MemorySort, string> = { recent: "Recent", name: "Name", notes: "Most notes" };

/** Who wrote a note, as the page says it. */
export const AUTHOR_LABEL: Record<BrainItemSrc, string> = { owner: "You", update: "Manager", model: "Auto-summary" };

/** Short section names for the list's breakdown ("3 tasks"). */
const SHORT: Record<BrainSectionId, [string, string?]> = {
  goal: ["goal"], state: ["state note"], decisions: ["decision"], roadmap: ["next step"], tasks: ["task"], conventions: ["convention"], donts: ["don't"], risks: ["risk"],
};

export const notesOf = (r: Pick<BrainListRow, "counts">) => BRAIN_SECTIONS.reduce((n, s) => n + (r.counts[s] ?? 0), 0);
export const worktreeNotes = (r: BrainListRow) => (r.worktrees ?? []).reduce((n, w) => n + notesOf(w), 0);
/** A row's label; a raw key is only a last resort for a row the server did not name. */
export const rowName = (r: BrainListRow) => r.name ?? r.key;

/** "4 tasks · 3 decisions · 1 risk": the biggest sections first, at most `max`. */
export function breakdown(r: Pick<BrainListRow, "counts">, max = 3): string {
  return BRAIN_SECTIONS.filter((s) => r.counts[s] > 0).sort((a, b) => r.counts[b] - r.counts[a]).slice(0, max)
    .map((s) => plural(r.counts[s], SHORT[s][0], SHORT[s][1])).join(" · ");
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
