import { GROUP_BG_PALETTE, GROUP_COLORS, LIMITS, trimSeen, type GroupColor, type SidebarDoc, type SidebarGroup } from "../../server/workspace.sidebar.types.ts";

export { GROUP_BG_PALETTE, GROUP_COLORS, LIMITS };
export type { GroupColor, SidebarDoc, SidebarGroup };

// Pure edits of the sidebar document. Each returns a new document; the hook sends it with If-Match and, after a 412,
// re-applies the same edit to the fresh copy, so an edit is a function and never a stale snapshot.

export type Edit = (doc: SidebarDoc) => SidebarDoc;

export const emptySidebar = (): SidebarDoc => ({ v: 1, groups: [], order: [], chatOrder: {}, member: {}, pins: [], pinnedChats: [], hidden: [], alias: {}, removed: [], seen: {} });

/** A fresh group id. */
export const newGroupId = (): string => `g-${crypto.randomUUID().slice(0, 8)}`;
/** The colour a new group gets: the first one no group uses yet. */
export const nextColor = (doc: SidebarDoc): GroupColor => GROUP_COLORS.find((c) => c !== "gray" && !doc.groups.some((g) => g.color === c)) ?? "gray";
export const cleanName = (name: string): string => name.trim().slice(0, LIMITS.name);

const mapGroup = (doc: SidebarDoc, id: string, fn: (g: SidebarGroup) => SidebarGroup): SidebarDoc => ({ ...doc, groups: doc.groups.map((g) => (g.id === id ? fn(g) : g)) });

export const addGroup = (g: SidebarGroup, projects: readonly string[] = []): Edit => (doc) => ({
  ...doc, groups: [...doc.groups, { ...g, name: cleanName(g.name) }], member: { ...doc.member, ...Object.fromEntries(projects.map((p) => [p, g.id])) },
});
export const renameGroup = (id: string, name: string): Edit => (doc) => (cleanName(name) ? mapGroup(doc, id, (g) => ({ ...g, name: cleanName(name) })) : doc);
export const recolorGroup = (id: string, color: GroupColor): Edit => (doc) => mapGroup(doc, id, (g) => ({ ...g, color }));
/** Sets the tag's header background (`#rrggbb`), or clears it with null. */
export const setGroupBg = (id: string, bg: string | null): Edit => (doc) => mapGroup(doc, id, ({ bg: _old, ...g }) => (bg ? { ...g, bg } : g));
/** Removes the group; its projects become Ungrouped. */
export const deleteGroup = (id: string): Edit => (doc) => ({
  ...doc, groups: doc.groups.filter((g) => g.id !== id), member: Object.fromEntries(Object.entries(doc.member).filter(([, g]) => g !== id)),
});
/** Takes back a group that was just made and never named: its projects return to the groups they were in (`was`: project to group). */
export const takeBackGroup = (id: string, was: Readonly<Record<string, string>>): Edit => (doc) => {
  const rest = deleteGroup(id)(doc);
  return { ...rest, member: { ...rest.member, ...Object.fromEntries(Object.entries(was).filter(([, g]) => rest.groups.some((x) => x.id === g))) } };
};
/** Puts a deleted group back with its projects (Undo). */
export const restoreGroup = (g: SidebarGroup, index: number, projects: readonly string[]): Edit => (doc) => {
  if (doc.groups.some((x) => x.id === g.id)) return doc;
  const groups = [...doc.groups];
  groups.splice(Math.min(index, groups.length), 0, g);
  return { ...doc, groups, member: { ...doc.member, ...Object.fromEntries(projects.map((p) => [p, g.id])) } };
};

/** Moves a group to `to` (an index in the group list, clamped). */
export const moveGroup = (id: string, to: number): Edit => (doc) => {
  const from = doc.groups.findIndex((g) => g.id === id);
  if (from < 0) return doc;
  const groups = doc.groups.filter((g) => g.id !== id);
  groups.splice(Math.max(0, Math.min(to, groups.length)), 0, doc.groups[from]!);
  return { ...doc, groups };
};

/** Alt+↑/↓ on a group: moves it to its neighbour's place among `shown` (the groups as shown, filters on). Unchanged at either end. */
export const moveGroupBy = (id: string, delta: -1 | 1, shown: readonly string[]): Edit => (doc) => {
  const i = shown.indexOf(id);
  const neighbour = shown[i + delta];
  if (i < 0 || !neighbour) return doc;
  const to = doc.groups.findIndex((g) => g.id === neighbour);
  return to < 0 ? doc : moveGroup(id, to)(doc);
};

/** Moves a project into a group (null = Ungrouped). */
export const setGroup = (project: string, group: string | null): Edit => (doc) => {
  const { [project]: _old, ...rest } = doc.member;
  return { ...doc, member: group && doc.groups.some((g) => g.id === group) ? { ...rest, [project]: group } : rest };
};

const toggle = (list: readonly string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
export const togglePin = (project: string): Edit => (doc) => ({ ...doc, pins: toggle(doc.pins, project) });
/** Hides worktree rows from the sidebar (or shows them again). */
export const hideRows = (ids: readonly string[]): Edit => (doc) => ({ ...doc, hidden: [...new Set([...doc.hidden, ...ids])].slice(0, LIMITS.projects) });
export const showRows = (ids: readonly string[]): Edit => (doc) => ({ ...doc, hidden: doc.hidden.filter((h) => !ids.includes(h)) });
/** Sets a project's display name; an empty name (or null) goes back to the folder name. The folder on disk is never renamed. */
export const setAlias = (project: string, name: string | null): Edit => (doc) => {
  const { [project]: _old, ...rest } = doc.alias;
  const next = cleanName(name ?? "");
  return { ...doc, alias: next ? { ...rest, [project]: next } : rest };
};
/** Removes projects from the Workspace lists (files stay on disk); keeps group, pin and alias so a restore is whole. */
export const removeProjects = (ids: readonly string[]): Edit => (doc) => ({ ...doc, removed: [...new Set([...doc.removed, ...ids])].slice(0, LIMITS.projects) });
export const restoreProjects = (ids: readonly string[]): Edit => (doc) => ({ ...doc, removed: doc.removed.filter((r) => !ids.includes(r)) });
/** Whether two removed lists differ as sets: then the project list (read once per page load, filtered by the server) is stale. */
export const removedChanged = (a: readonly string[], b: readonly string[]): boolean => a.length !== b.length || a.some((x) => !b.includes(x));
export const togglePinChat = (chat: string): Edit => (doc) => ({ ...doc, pinnedChats: toggle(doc.pinnedChats, chat) });

/**
 * The full manual order with the shown projects in their display order: each slot a shown project holds is refilled in
 * display order, so projects hidden by a filter or search keep their places; shown projects never placed go at the end.
 */
export function mergeOrder(order: readonly string[], shown: readonly string[]): string[] {
  const vis = new Set(shown);
  const full = [...new Set([...order, ...shown])];
  let next = 0;
  return full.map((p) => (vis.has(p) ? shown[next++]! : p));
}

/**
 * Drops `project` into `group` just before `before` (a project id; null = at the end of that group). `shown` is every
 * project in its current display order: the manual order is rebuilt from it, so projects that were never placed keep
 * where they show now instead of jumping.
 */
export const placeProject = (project: string, group: string | null, before: string | null, shown: readonly string[]): Edit => (doc) => {
  const grouped = setGroup(project, group)(doc);
  const order = mergeOrder(doc.order, shown).filter((p) => p !== project);
  let at = before === null ? -1 : order.indexOf(before);
  if (at < 0) {
    const last = order.findLastIndex((p) => (grouped.member[p] ?? null) === group);
    at = last < 0 ? order.length : last + 1;
  }
  order.splice(at, 0, project);
  return { ...grouped, order: order.slice(0, LIMITS.projects) };
};

/** Alt+↑/↓: swaps a project with its neighbour among `siblings` (its group as shown). Unchanged at either end. */
export const moveProjectBy = (project: string, delta: -1 | 1, siblings: readonly string[], shown: readonly string[]): Edit => (doc) => {
  const i = siblings.indexOf(project);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= siblings.length) return doc;
  const group = doc.member[project] ?? null;
  // Down: land before the item after the neighbour (null = end of the group).
  const before = delta < 0 ? siblings[j]! : siblings[j + 1] ?? null;
  return placeProject(project, group, before, shown)(doc);
};

/** Remembers that the owner saw a chat up to `at`; never moves the time back. */
export const markSeen = (chat: string, at: string): Edit => (doc) => {
  const was = doc.seen[chat];
  return was && was >= at ? doc : { ...doc, seen: trimSeen({ ...doc.seen, [chat]: at }) };
};
export const markUnread = (chat: string): Edit => (doc) => ({ ...doc, seen: trimSeen({ ...doc.seen, [chat]: "" }) });

/**
 * A chat is unread when it was marked so, or moved after the owner last looked. A chat never looked at here counts as read:
 * otherwise every old chat would turn bold on first use.
 */
export function isUnread(doc: SidebarDoc, chat: string, lastEventAt: string | null): boolean {
  const seen = doc.seen[chat];
  if (seen === "") return true;
  return seen !== undefined && !!lastEventAt && lastEventAt > seen;
}

/** What is being dragged, and what it is over: a project row (line before/after it) or a group header (line, or `into` it). */
export type DragItem = { kind: "project" | "group"; id: string };
export type DropOver = { kind: "project"; id: string; edge: "before" | "after" } | { kind: "group"; key: string; edge: "before" | "after" | null };
/** Groups as shown, each with its project ids in display order (`key` "" = Ungrouped). */
export type ShownGroups = readonly { key: string; projects: readonly string[] }[];

/** The edit a drop makes, or null when it would change nothing (a group onto a project, an item onto itself). */
export function dropEdit(drag: DragItem, over: DropOver, shown: ShownGroups): Edit | null {
  const flat = shown.flatMap((g) => g.projects);
  if (drag.kind === "project") {
    if (over.kind === "group") return placeProject(drag.id, over.key || null, null, flat);
    if (over.id === drag.id) return null;
    const g = shown.find((x) => x.projects.includes(over.id));
    if (!g) return null;
    const rest = g.projects.filter((p) => p !== drag.id);
    const at = rest.indexOf(over.id);
    const before = over.edge === "before" ? over.id : rest[at + 1] ?? null;
    return placeProject(drag.id, g.key || null, before, flat);
  }
  if (over.kind !== "group" || over.key === drag.id) return null;
  return (doc) => {
    const others = doc.groups.filter((x) => x.id !== drag.id);
    const t = over.key ? others.findIndex((x) => x.id === over.key) : others.length; // Ungrouped stays last: drop lands at the end
    return moveGroup(drag.id, t < 0 ? others.length : over.edge === "after" ? t + 1 : t)(doc);
  };
}
