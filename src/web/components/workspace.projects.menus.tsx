import { Archive, ArrowDown, ListChecks, ArrowUp, Check, Circle, Copy, Eye, EyeOff, FolderInput, FolderX, MailOpen, Mail, PaintBucket, Palette, Pencil, Pin, PinOff, Plus, SquarePen, TextCursorInput, Trash2, Undo2 } from "lucide-react";
import { ContextMenu, type MenuItem } from "@/components/workspace.context.menu.tsx";
import { SWATCH } from "@/components/workspace.projects.row.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import {
  GROUP_BG_PALETTE, GROUP_COLORS, hideRows, markSeen, markUnread, moveGroupBy, moveProjectBy, recolorGroup, setAlias, setGroup, setGroupBg, showRows, togglePin, togglePinChat, type Edit, type SidebarDoc, type SidebarGroup,
} from "@/lib/workspace.sidebar.ops.ts";
import { deleteBlock } from "@/lib/workspace.chats.clean.ts";
import { isLinkedWorktree, removeBlock, type WorktreeState } from "@/lib/workspace.worktree.ts";
import { chatHome, moveChatBy } from "@/lib/workspace.sidebar.order.ts";
import { nodeById, removeProjectBlock, type ChatLine, type GroupNode, type ProjectNode, type SidebarModel } from "@/lib/workspace.sidebar.model.ts";

// Row menus of the sidebar: project (New chat, Pin, Move to group…, Move up/down; a worktree adds Hide and Remove…), chat (Pin,
// Move up/down, Mark as unread/read, Archive, Delete) and
// group (Rename, Change colour…, Move up/down, Delete). "Move to group…" and "Change colour…" open a second menu in place.

export type MenuState =
  | { kind: "project"; at: { x: number; y: number }; node: ProjectNode }
  | { kind: "move"; at: { x: number; y: number }; node: ProjectNode }
  | { kind: "chat"; at: { x: number; y: number }; chat: ChatLine }
  | { kind: "group"; at: { x: number; y: number }; g: GroupNode }
  | { kind: "color"; at: { x: number; y: number }; g: SidebarGroup }
  | { kind: "bg"; at: { x: number; y: number }; g: SidebarGroup };

interface Props {
  menu: MenuState | null; doc: SidebarDoc; model: SidebarModel; editable: boolean;
  setMenu: (m: MenuState | null) => void; apply: (edit: Edit) => void; onReorder: () => void;
  /** The open worktree menu's removal check. */ worktree: WorktreeState | null; onRemoveWorktree: (node: ProjectNode) => void;
  onArchiveChat: (chat: ChatLine) => void; onDeleteChat: (chat: ChatLine) => void; onHidden: (text: string, undo: Edit) => void;
  onNewChat: (root: string) => void; onNewGroup: (projects: string[]) => void; onRename: (groupId: string) => void; onDelete: (g: SidebarGroup) => void;
  /** Rename… and Remove from Workspace… of a project row: the pane owns the dialogs, Undo and Copy path's notice. */
  onRenameProject?: (node: ProjectNode) => void; onRemoveProject?: (node: ProjectNode) => void; onCopied?: (text: string) => void;
  /** Puts focus back on the row the menu was opened from. */ onClosed: () => void;
}

const sub = (fn: () => void) => () => setTimeout(fn, 0); // the first menu closes (popover toggle) before the second opens

export function SidebarMenus({ menu, doc, model, editable, setMenu, apply, onReorder, worktree, onRemoveWorktree, onArchiveChat, onDeleteChat, onHidden, onRenameProject, onRemoveProject, onCopied, onNewChat, onNewGroup, onRename, onDelete, onClosed }: Props) {
  if (!menu) return null;
  const shown = model.flat.map((p) => p.root.id);
  let label = "";
  let items: MenuItem[] = [];
  if (menu.kind === "project") {
    const id = menu.node.root.id;
    const n = nodeById(model, id) ?? menu.node; // the row in this render's model: `menu.node` is from the render the menu was opened in
    const siblings = model.groups.find((g) => g.projects.some((p) => p.root.id === id))?.projects.map((p) => p.root.id) ?? [];
    const move = (d: -1 | 1) => { apply(moveProjectBy(id, d, siblings, shown)); onReorder(); };
    label = `${n.root.name} actions`;
    items = [
      { id: "new", label: "New chat", icon: <SquarePen />, onSelect: () => onNewChat(id) },
      ...(editable ? [
        { id: "pin", label: n.pinned ? "Unpin" : "Pin to top", icon: n.pinned ? <PinOff /> : <Pin />, onSelect: () => apply(togglePin(id)) },
        { id: "move", label: "Move to group…", icon: <FolderInput />, onSelect: sub(() => setMenu({ kind: "move", at: menu.at, node: n })) },
        { id: "up", label: "Move up", icon: <ArrowUp />, hint: "⌥↑", onSelect: () => move(-1) },
        { id: "down", label: "Move down", icon: <ArrowDown />, hint: "⌥↓", onSelect: () => move(1) },
        ...(onRenameProject ? [{ id: "rename", label: "Rename…", icon: <TextCursorInput />, onSelect: () => onRenameProject(n) }] : []),
        ...(doc.alias[id] ? [{ id: "reset", label: "Reset name", icon: <Undo2 />, onSelect: () => apply(setAlias(id, null)) }] : []),
        ...(n.hiddenWorktrees.length ? [{ id: "unhide", label: `Show ${n.hiddenWorktrees.length} hidden worktree${n.hiddenWorktrees.length === 1 ? "" : "s"}`, icon: <Eye />, onSelect: () => apply(showRows(n.hiddenWorktrees)) }] : []),
        ...(isLinkedWorktree(n) ? [
          { id: "hide", label: "Hide from sidebar", icon: <EyeOff />, onSelect: () => { apply(hideRows([id])); onHidden(`Hid “${n.git?.branch ?? n.root.name}” from the sidebar.`, showRows([id])); } },
          { id: "remove", label: "Remove worktree…", icon: <Trash2 />, danger: true, disabled: removeBlock(worktree, id), onSelect: () => onRemoveWorktree(n) },
        ] : []),
      ] : []),
      { id: "copy", label: "Copy path", icon: <Copy />, onSelect: () => { navigator.clipboard.writeText(n.root.path_display).then(() => onCopied?.("Copied the path."), (e: unknown) => onCopied?.(`Could not copy the path: ${(e as Error).message}`)); } },
      ...(editable && onRemoveProject ? [{ id: "forget", label: "Remove from Workspace…", icon: <FolderX />, danger: true, disabled: removeProjectBlock(n) ?? undefined, onSelect: () => onRemoveProject(n) }] : []),
    ];
  } else if (menu.kind === "move") {
    const id = menu.node.root.id;
    const cur = doc.member[id] ?? null;
    label = `Move ${menu.node.root.name} to a group`;
    items = [
      ...doc.groups.map((g) => ({ id: g.id, label: g.name, icon: cur === g.id ? <Check /> : <span aria-hidden className={cn("size-2.5 rounded-full", SWATCH[g.color])} />, onSelect: () => apply(setGroup(id, g.id)) })),
      { id: "none", label: "Ungrouped", icon: cur === null ? <Check /> : <Circle />, onSelect: () => apply(setGroup(id, null)) },
      { id: "new", label: "New group…", icon: <Plus />, onSelect: () => onNewGroup([id]) },
    ];
  } else if (menu.kind === "chat") {
    const c = menu.chat;
    const home = chatHome(model, c.id);
    const moveChat = (d: -1 | 1) => { if (home) apply(moveChatBy(home.root.id, c.id, d, home.chats.map((x) => x.id))); };
    label = `${c.title} actions`;
    items = [{ id: "board", label: "Work board", icon: <ListChecks />, onSelect: () => { location.hash = hashHref("/workspace", { chat: c.id, board: "1" }); } }, ...(editable ? [
      { id: "pin", label: c.pinned ? "Unpin chat" : "Pin chat", icon: c.pinned ? <PinOff /> : <Pin />, onSelect: () => apply(togglePinChat(c.id)) },
      ...(home && home.chats.length > 1 ? [
        { id: "up", label: "Move up", icon: <ArrowUp />, hint: "⌥↑", onSelect: () => moveChat(-1) },
        { id: "down", label: "Move down", icon: <ArrowDown />, hint: "⌥↓", onSelect: () => moveChat(1) },
      ] : []),
      c.unread
        ? { id: "read", label: "Mark as read", icon: <MailOpen />, onSelect: () => apply(markSeen(c.id, c.at ?? new Date().toISOString())) }
        : { id: "unread", label: "Mark as unread", icon: <Mail />, onSelect: () => apply(markUnread(c.id)) },
      { id: "archive", label: "Archive", icon: <Archive />, onSelect: () => onArchiveChat(c) },
      { id: "delete", label: "Delete…", icon: <Trash2 />, danger: true, disabled: deleteBlock(c) ?? undefined, onSelect: () => onDeleteChat(c) },
    ] : [])];
  } else if (menu.kind === "group" && menu.g.group) {
    const g = menu.g.group;
    const shownGroups = model.groups.flatMap((x) => (x.group ? [x.group.id] : []));
    label = `Group ${g.name} actions`;
    items = [
      { id: "rename", label: "Rename", icon: <Pencil />, hint: "F2", onSelect: () => onRename(g.id) },
      { id: "color", label: "Change colour…", icon: <Palette />, onSelect: sub(() => setMenu({ kind: "color", at: menu.at, g })) },
      { id: "bg", label: "Background…", icon: <PaintBucket />, onSelect: sub(() => setMenu({ kind: "bg", at: menu.at, g })) },
      { id: "up", label: "Move up", icon: <ArrowUp />, hint: "⌥↑", onSelect: () => apply(moveGroupBy(g.id, -1, shownGroups)) },
      { id: "down", label: "Move down", icon: <ArrowDown />, hint: "⌥↓", onSelect: () => apply(moveGroupBy(g.id, 1, shownGroups)) },
      { id: "delete", label: "Delete group…", icon: <Trash2 />, danger: true, onSelect: () => onDelete(g) },
    ];
  } else if (menu.kind === "color") {
    const g = menu.g;
    label = `Colour of ${g.name}`;
    items = GROUP_COLORS.map((c) => ({ id: c, label: c[0]!.toUpperCase() + c.slice(1), icon: g.color === c ? <Check /> : <span aria-hidden className={cn("size-3 rounded-full", SWATCH[c])} />, onSelect: () => apply(recolorGroup(g.id, c)) }));
  } else if (menu.kind === "bg") {
    const g = menu.g;
    label = `Background of ${g.name}`;
    items = [
      { id: "none", label: "None", icon: !g.bg ? <Check /> : <Circle />, onSelect: () => apply(setGroupBg(g.id, null)) },
      ...GROUP_BG_PALETTE.map((c) => ({ id: c.hex, label: c.name, icon: g.bg === c.hex ? <Check /> : <span aria-hidden style={{ background: c.hex }} className="size-3 rounded-full border" />, onSelect: () => apply(setGroupBg(g.id, c.hex)) })),
    ];
  }
  if (!items.length) return null;
  return <ContextMenu key={`${menu.kind}:${menu.at.x}:${menu.at.y}`} at={menu.at} label={label} items={items} onClose={(() => { let done = false; return () => { if (!done) { done = true; setMenu(null); onClosed(); } }; })()} />;
}
