// Shared shape of the Workspace sidebar document (server store and web bundle). No node imports.

/** Colours a group may take; the page maps each to a swatch. */
export const GROUP_COLORS = ["gray", "red", "orange", "amber", "green", "teal", "blue", "violet", "pink"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/** Soft header backgrounds a tag may take (the menu offers these plus "none"); any other `#rrggbb` is accepted too. */
export const GROUP_BG_PALETTE = [
  { name: "Soft red", hex: "#fecaca" }, { name: "Soft orange", hex: "#fed7aa" }, { name: "Soft amber", hex: "#fde68a" }, { name: "Soft yellow", hex: "#fef08a" },
  { name: "Soft green", hex: "#bbf7d0" }, { name: "Soft teal", hex: "#99f6e4" }, { name: "Soft sky", hex: "#bae6fd" }, { name: "Soft blue", hex: "#bfdbfe" },
  { name: "Soft violet", hex: "#ddd6fe" }, { name: "Soft pink", hex: "#fbcfe8" },
] as const;
const HEX = /^#[0-9a-f]{6}$/i;
/** True for a palette colour or any `#rrggbb`. */
export const isGroupBg = (v: unknown): v is string => typeof v === "string" && HEX.test(v);

/** Caps of one document. Lists over a cap are trimmed, not refused, so a document saved by an older version still loads. */
export const LIMITS = { groups: 100, name: 60, projects: 300, pins: 100, seen: 500, key: 1024, chat: 128, orderedProjects: 50, chatsPerProject: 100 } as const;
/** PUT body cap: a document at every limit with the longest keys is about 1.6 MB (850 KB plus the chat orders), so 2 MiB leaves headroom. */
export const SIDEBAR_MAX_BYTES = 2 * 1024 * 1024;
export const GROUP_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const ISO_MAX = 40;

/** A group (tag) of projects. A project belongs to at most one (`member`), kept as a single id so multi-labels can come later. */
export interface SidebarGroup { id: string; name: string; color: GroupColor; /** Header background `#rrggbb`; absent = the default look. */ bg?: string }

/** The stored document. `seen[chat]` is when the owner last looked at that chat; `""` means marked as unread. */
export interface SidebarDoc {
  v: 1;
  groups: SidebarGroup[];
  /** Manual project order (Manual sort); projects not listed follow, by name. */
  order: string[];
  /** Manual chat order per project (drag, Move up/down, "Sort by recent activity"); chats not listed show above the listed ones, newest created first. */
  chatOrder: Record<string, string[]>;
  /** Project → group id; a project without an entry is Ungrouped. */
  member: Record<string, string>;
  pins: string[];
  pinnedChats: string[];
  /** Worktree rows the owner hid from the sidebar ("Hide from sidebar"); the parent project's menu shows them again. */
  hidden: string[];
  /** Display name per project path ("Rename…"); the folder on disk keeps its name. A project without an entry shows its folder name. */
  alias: Record<string, string>;
  /** Projects the owner removed from the Workspace ("Remove from Workspace…"): hidden from every project list, files untouched. Opening the folder again clears it. */
  removed: string[];
  seen: Record<string, string>;
}


/** The newest `LIMITS.seen` entries of `seen` ("" = marked unread counts as newest). Server and page both trim with it before a write. */
export function trimSeen(seen: Readonly<Record<string, string>>): Record<string, string> {
  const all = Object.entries(seen);
  if (all.length <= LIMITS.seen) return { ...seen };
  const key = (t: string) => t || "~"; // "~" sorts after every ISO time
  return Object.fromEntries(all.sort(([, a], [, b]) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0)).slice(0, LIMITS.seen));
}
