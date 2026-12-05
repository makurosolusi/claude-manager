// Shared shape of the Workspace sidebar document (server store and web bundle). No node imports.

/** Colours a group may take; the page maps each to a swatch. */
export const GROUP_COLORS = ["gray", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

export const LIMITS = { groups: 100, name: 60, projects: 1000, pins: 500, seen: 2000, key: 4096, chat: 128 } as const;
export const GROUP_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const ISO_MAX = 40;

/** A group (tag) of projects. A project belongs to at most one (`member`), kept as a single id so multi-labels can come later. */
export interface SidebarGroup { id: string; name: string; color: GroupColor }

/** The stored document. `seen[chat]` is when the owner last looked at that chat; `""` means marked as unread. */
export interface SidebarDoc {
  v: 1;
  groups: SidebarGroup[];
  /** Manual project order (Manual sort); projects not listed follow, newest first. */
  order: string[];
  /** Project → group id; a project without an entry is Ungrouped. */
  member: Record<string, string>;
  pins: string[];
  pinnedChats: string[];
  seen: Record<string, string>;
}

