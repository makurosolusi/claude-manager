import { words } from "../../lang/lang.ts";
import { fmtDuration } from "@/lib/format.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { shortAgo, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { placeProject, togglePin, type Edit, type SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";

// The Workspace board's data, pure: projects laid out as one column per tag (plus Untagged), the pinned strip, the search
// and the edits a drop makes. The component only draws what this returns.

export interface BoardColumn {
  /** The tag id; null is the Untagged column. */
  id: string | null; name: string; tag: SidebarGroup | null; projects: ProjectNode[];
}
export interface Board { pinned: ProjectNode[]; columns: BoardColumn[]; /** Projects that match the search, over all columns. */ shown: number }

const SAY = words(
  {
    untagged: "Untagged", moved: (name: string, column: string, at: number, of: number) => `${name} moved to ${column}, position ${at} of ${of}`,
    pinnedIn: (name: string, column: string) => `${name} pinned in ${column}`,
  },
  {
    untagged: "Tanpa tag", moved: (name, column, at, of) => `${name} dipindah ke ${column}, posisi ${at} dari ${of}`,
    pinnedIn: (name, column) => `${name} disematkan di ${column}`,
  },
);

/** What a card shows besides the name: the latest chat, led by its manager's call name (as in the sidebar) when one runs it. */
export function sessionLine(p: ProjectNode): string {
  const c = p.chats[0];
  return c ? (c.agent ? `${callNameOf({ callName: c.call, agent: c.agent })} · ${c.title}` : c.title) : "";
}

/** True when the project's name, path or latest chat contains the query (case-insensitive); an empty query matches all. */
export function matchesBoard(p: ProjectNode, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [p.root.name, p.root.path_display, sessionLine(p)].some((s) => (s ?? "").toLowerCase().includes(q));
}

/** Every tag in the owner's order, then Untagged, each with its matching projects; empty tags stay as drop targets. */
export function buildBoard(tags: readonly SidebarGroup[], projects: readonly ProjectNode[], query = ""): Board {
  const hits = projects.filter((p) => matchesBoard(p, query));
  const ids = new Set(tags.map((t) => t.id));
  const columns: BoardColumn[] = [
    ...tags.map((t) => ({ id: t.id, name: t.name, tag: t, projects: hits.filter((p) => p.group === t.id) })),
    { id: null, name: SAY().untagged, tag: null, projects: hits.filter((p) => p.group === null || !ids.has(p.group)) },
  ];
  return { pinned: hits.filter((p) => p.pinned), columns, shown: hits.length };
}

const DAY_MS = 86_400_000;
/** The age chip of a card: "now", "5m", "3h", then whole days ("9d", never weeks); empty without activity. */
export function ageOf(p: ProjectNode, now: number): string {
  if (!p.at) return "";
  const days = Math.floor((now - Date.parse(p.at)) / DAY_MS);
  return days >= 1 ? fmtDuration(days * DAY_MS) : shortAgo(p.at, now);
}

/** Pins a project without changing its tag; a project that is already pinned stays pinned (a drop never unpins). */
export const pinProject = (project: string): Edit => (doc) => (doc.pins.includes(project) ? doc : { ...doc, pins: [...doc.pins, project] });

/** Where a card can really land among a column's other cards: pinned projects sort first, so it stays on its own side. */
export function landingIndex(others: readonly ProjectNode[], pinned: boolean, wanted: number): number {
  const pins = others.filter((p) => p.pinned).length;
  return Math.min(Math.max(wanted, pinned ? 0 : pins), pinned ? pins : others.length);
}

/** One move on the board: the sentence that says it, the edit that stores it and the edit that takes it back. */
export interface BoardMove { text: string; edit: Edit; undo: Edit }
/** A place on the board: the column, the index among its shown cards without the moved one, and whether the drop pins. */
export interface BoardPlace { group: string | null; index: number; pin?: boolean }

const both = (first: Edit, then: Edit): Edit => (doc) => then(first(doc));

/** The move of `id` to `to`, or null when nothing would change. `projects` is in display order, `query` the board's search. */
export function planMove(tags: readonly SidebarGroup[], projects: readonly ProjectNode[], query: string, id: string, to: BoardPlace): BoardMove | null {
  const node = projects.find((p) => p.root.id === id);
  const all = buildBoard(tags, projects).columns;
  const from = all.find((c) => c.projects.some((p) => p.root.id === id));
  const shown = buildBoard(tags, projects, query).columns.find((c) => c.id === to.group);
  if (!node || !from || !shown) return null;
  const others = shown.projects.filter((p) => p.root.id !== id);
  const pins = !!to.pin && !node.pinned;
  const at = landingIndex(others, node.pinned || pins, to.index);
  if (!pins && from.id === shown.id && at === shown.projects.findIndex((p) => p.root.id === id)) return null;

  const column = all.find((c) => c.id === shown.id)!.projects.map((p) => p.root.id).filter((p) => p !== id);
  const last = others.at(-1)?.root.id;
  const before = others[at]?.root.id ?? (last ? column[column.indexOf(last) + 1] ?? null : null);
  const order = projects.map((p) => p.root.id);
  const place = placeProject(id, shown.id, before, order);
  const fromIds = from.projects.map((p) => p.root.id);
  const back = placeProject(id, from.id, fromIds[fromIds.indexOf(id) + 1] ?? null, order);
  return {
    text: pins ? SAY().pinnedIn(node.root.name, shown.name) : SAY().moved(node.root.name, shown.name, at + 1, others.length + 1),
    edit: pins ? both(pinProject(id), place) : place,
    undo: pins ? both(togglePin(id), back) : back,
  };
}

/** The projects a column "+" can add to a tag: every project not already in it, matching the search, in the given order. */
export function pickerCandidates(projects: readonly ProjectNode[], tag: string, query = ""): ProjectNode[] {
  return projects.filter((p) => p.group !== tag && matchesBoard(p, query));
}

export const EDGE_ZONE = 48;
export const EDGE_MAX_SPEED = 18;
/** Pixels to scroll per frame while a card is dragged at `x`: negative near the left edge, positive near the right, 0 elsewhere; grows with depth into the zone. */
export function edgeScrollSpeed(x: number, left: number, right: number, zone = EDGE_ZONE, max = EDGE_MAX_SPEED): number {
  if (right - left <= 2 * zone) return 0;
  if (x < left + zone) return -Math.round(max * Math.min(1, (left + zone - x) / zone));
  if (x > right - zone) return Math.round(max * Math.min(1, (x - (right - zone)) / zone));
  return 0;
}
