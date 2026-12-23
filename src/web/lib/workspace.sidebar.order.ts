import { LIMITS, type SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import type { GroupNode, ProjectNode, SidebarModel } from "./workspace.sidebar.model.ts";

// The owner's chat order in each project, and the guards that keep rows still while the owner points at them. In his own order
// live updates (status, activity) never move a row: only a drag or Move up/down writes an order. Newest first moves rows, but not under the pointer.

type Edit = (doc: SidebarDoc) => SidebarDoc;

/** Sets one project's chat order; that project becomes the newest entry, so the oldest orders fall off past the cap. */
export const setChatOrder = (project: string, ids: readonly string[]): Edit => (doc) => {
  const { [project]: _old, ...rest } = doc.chatOrder;
  const all = Object.entries({ ...rest, [project]: [...new Set(ids)].slice(0, LIMITS.chatsPerProject) });
  return { ...doc, chatOrder: Object.fromEntries(all.slice(-LIMITS.orderedProjects)) };
};

/** Drops `chat` just before `before` (null = at the end) among `shown`, the project's chats in their display order. */
export const placeChat = (project: string, chat: string, before: string | null, shown: readonly string[]): Edit => {
  const rest = shown.filter((c) => c !== chat);
  const at = before === null ? -1 : rest.indexOf(before);
  rest.splice(at < 0 ? rest.length : at, 0, chat);
  return setChatOrder(project, rest);
};

/** Alt+↑/↓ or Move up/down on a chat: swaps it with its neighbour in `shown`. Unchanged at either end. */
export const moveChatBy = (project: string, chat: string, delta: -1 | 1, shown: readonly string[]): Edit => (doc) => {
  const i = shown.indexOf(chat);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= shown.length) return doc;
  return placeChat(project, chat, delta < 0 ? shown[j]! : shown[j + 1] ?? null, shown)(doc);
};

/** A chat dropped on another chat row of the same project, above or below it; null when it changes nothing. */
export function chatDropEdit(project: string, chat: string, over: { id: string; edge: "before" | "after" }, shown: readonly string[]): Edit | null {
  if (over.id === chat || !shown.includes(over.id)) return null;
  const rest = shown.filter((c) => c !== chat);
  const before = over.edge === "before" ? over.id : rest[rest.indexOf(over.id) + 1] ?? null;
  return placeChat(project, chat, before, shown);
}

/** The project row a chat is listed under, else undefined. */
export const chatHome = (m: SidebarModel, chat: string): ProjectNode | undefined => m.all.find((n) => n.chats.some((c) => c.id === chat));

/** Chat ids per project, and project ids per group, as shown: to hold while the owner points at the sidebar. */
export type HeldOrder = ReadonlyMap<string, readonly string[]>;
const groupId = (g: GroupNode) => `group:${g.group?.id ?? ""}`;
export const heldOf = (m: SidebarModel): HeldOrder => new Map([
  ...m.all.map((n) => [n.root.id, n.chats.map((c) => c.id)] as const),
  ...m.groups.map((g) => [groupId(g), g.projects.map((p) => p.root.id)] as const),
]);

/**
 * The model with every list in the held order: rows under the pointer never move. A row that appeared meanwhile goes last, and
 * takes its real place once the pointer leaves. Sorts in place: the model is rebuilt every render.
 */
export function holdOrder(m: SidebarModel, held: HeldOrder): SidebarModel {
  const keep = <T,>(list: readonly T[], ids: readonly string[] | undefined, idOf: (item: T) => string): T[] => {
    if (!ids) return [...list];
    const rank = new Map(ids.map((id, n) => [id, n]));
    const at = (item: T) => rank.get(idOf(item)) ?? ids.length;
    return [...list].sort((a, b) => at(a) - at(b));
  };
  for (const n of m.all) n.chats = keep(n.chats, held.get(n.root.id), (c) => c.id);
  for (const g of m.groups) g.projects = keep(g.projects, held.get(groupId(g)), (p) => p.root.id);
  m.flat = m.groups.flatMap((g) => g.projects);
  return m;
}
