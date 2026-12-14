import { LIMITS, type SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import type { ChatLine, ProjectNode, SidebarModel } from "./workspace.sidebar.model.ts";

// The owner's chat order under each project, and the guards that keep rows still while the owner points at them. Live
// updates (status, activity) never move a row: only a drag, Move up/down or "Sort by recent activity" writes an order.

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

const familyOf = (n: ProjectNode): ProjectNode[] => [n, ...n.worktrees, ...n.hiddenNodes];
const allNodes = (m: SidebarModel): ProjectNode[] => [...m.flat, ...m.temp].flatMap(familyOf);
const byActivity = <T extends { at: string | null }>(list: readonly T[]): T[] => [...list].sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));

/** The project row a chat is listed under, else undefined. */
export const chatHome = (m: SidebarModel, chat: string): ProjectNode | undefined => allNodes(m).find((n) => n.chats.some((c) => c.id === chat));

/**
 * "Sort by recent activity", once: writes the projects (most recent first) and every project's chats (same) as the manual
 * order. Nothing re-sorts afterwards; activity keeps showing as markers.
 */
export const sortByRecent = (m: SidebarModel): Edit => (doc) => {
  const projects = byActivity([...m.flat, ...m.temp]).map((n) => n.root.id);
  const order = [...projects, ...doc.order.filter((p) => !projects.includes(p))].slice(0, LIMITS.projects);
  return allNodes(m).filter((n) => n.chats.length > 1).reduce((d, n) => setChatOrder(n.root.id, byActivity(n.chats).map((c) => c.id))(d), { ...doc, order });
};

/** Chat ids per project as shown, to hold while the owner points at the tree. */
export type HeldOrder = ReadonlyMap<string, readonly string[]>;
export const heldOf = (m: SidebarModel): HeldOrder => new Map(allNodes(m).map((n) => [n.root.id, n.chats.map((c) => c.id)]));

/**
 * The model with each project's chats in the held order: rows under the pointer never move. A chat that appeared meanwhile
 * goes last (behind "+N more"), and takes its real place once the pointer leaves. Sorts in place: the model is rebuilt every render.
 */
export function holdOrder(m: SidebarModel, held: HeldOrder): SidebarModel {
  const keep = (chats: readonly ChatLine[], ids: readonly string[] | undefined): ChatLine[] => {
    if (!ids) return [...chats];
    const rank = new Map(ids.map((id, n) => [id, n]));
    return [...chats].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  };
  for (const n of allNodes(m)) n.chats = keep(n.chats, held.get(n.root.id));
  return m;
}
