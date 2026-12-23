import { words } from "../../lang/lang.ts";
import { fmtDuration } from "@/lib/format.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { shortAgo, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import type { Edit, SidebarGroup } from "@/lib/workspace.sidebar.ops.ts";

// The Workspace board's data, pure: projects laid out as one column per tag (plus Untagged), the pinned strip, the search
// and the edits a drop makes. The component only draws what this returns.

export interface BoardColumn {
  /** The tag id; null is the Untagged column. */
  id: string | null; name: string; tag: SidebarGroup | null; projects: ProjectNode[];
}
export interface Board { pinned: ProjectNode[]; columns: BoardColumn[]; /** Projects that match the search, over all columns. */ shown: number }

const SAY = words({ untagged: "Untagged" }, { untagged: "Tanpa tag" });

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
