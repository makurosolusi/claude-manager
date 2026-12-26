import { familyOf, isLoud, type GroupNode, type ProjectNode, type SidebarModel } from "./workspace.sidebar.model.ts";

// The two quiet corners of the projects tree: "Others" (projects left alone for long, folded per group) and the monthly offer
// to take temporary and removed projects off the list. Pure.

/** Fewer than this stay where they are: a fold would take the room of the row it hides. */
export const OTHERS_MIN = 2;
export interface Split { shown: ProjectNode[]; others: ProjectNode[] }
/** The project in view is this one, or one of its worktrees. */
const holds = (p: ProjectNode, selected: string | undefined): boolean => familyOf(p).some((x) => x.root.id === selected);

/** A group's rows, and the ones that fold into its "Others"; while that is closed, the project in view stays among the rows. */
export function splitOthers(m: SidebarModel, g: GroupNode, open: boolean, selected: string | undefined): Split {
  const others = g.projects.filter((p) => p.quiet && (open || !holds(p, selected)));
  if (others.length < OTHERS_MIN || m.flat.every((p) => p.quiet)) return { shown: g.projects, others: [] }; // all are old: a list of nothing helps nobody
  const folded = new Set(others);
  return { shown: g.projects.filter((p) => !folded.has(p)), others };
}

/** The rows Move up/down steps over: those in the same part of the group (a folded project is no neighbour of a shown one). */
export function neighboursOf(m: SidebarModel, id: string): string[] {
  const g = m.groups.find((x) => x.projects.some((p) => p.root.id === id));
  if (!g) return [];
  const { shown, others } = splitOthers(m, g, true, undefined);
  return (others.some((p) => p.root.id === id) ? others : shown).map((p) => p.root.id);
}

/** Every project in the order the eye meets them, the folded ones last: the collapsed strip, and ⌘1-9. */
export function inSight(m: SidebarModel, isOpen: (group: string) => boolean, selected: string | undefined): ProjectNode[] {
  const parts = m.groups.map((g) => ({ open: isOpen(g.group?.id ?? ""), ...splitOthers(m, g, isOpen(g.group?.id ?? ""), selected) }));
  return [...parts.flatMap((p) => (p.open ? [...p.shown, ...p.others] : p.shown)), ...parts.flatMap((p) => (p.open ? [] : p.others))];
}

const DAY_MS = 86_400_000;
export const TIDY_EVERY_DAYS = 30;
/** Fewer leftovers than this are not worth a word. */
export const TIDY_MIN = 3;
/** When the offer was last made, and whether he answered it. */
export interface Tidy { at: number; done: boolean }

/** A new offer may be made: none yet, or the last one is a month old. */
export const tidyDue = (t: Tidy | null, now: number): boolean => !t || now - t.at >= TIDY_EVERY_DAYS * DAY_MS;
/** The offer shows: due, or made less than a day ago and not answered. */
export const tidyShown = (t: Tidy | null, now: number): boolean => tidyDue(t, now) || (!t!.done && now - t!.at < DAY_MS);

/** Temporary and removed projects nobody needs right now; empty when they are too few to offer. `removed`: already off the list, there only for their chats. */
export function leftovers(m: SidebarModel, selected: string | undefined, removed: readonly string[] = []): ProjectNode[] {
  const list = m.temp.filter((p) => !p.pinned && !removed.includes(p.root.id) && !holds(p, selected) && !isLoud(p));
  return list.length < TIDY_MIN ? [] : list;
}
