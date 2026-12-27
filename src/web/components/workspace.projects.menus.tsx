import { ArrowDown, ArrowUp, Check, Circle, Copy, Eye, EyeOff, FolderInput, Folders, FolderX, PaintBucket, Palette, Pencil, Pin, PinOff, Plus, SquarePen, TextCursorInput, Trash2, Undo2 } from "lucide-react";
import { ContextMenu, type MenuItem } from "@/components/workspace.context.menu.tsx";
import { SWATCH, SWATCH_TEXT } from "@/components/workspace.projects.row.tsx";
import { pinUndo, tagUndo } from "@/components/workspace.projects.tagdrop.tsx";
import { cn } from "@/lib/cn.ts";
import {
  GROUP_BG_PALETTE, GROUP_COLORS, hideRows, moveGroupBy, moveProjectBy, recolorGroup, setAlias, setGroup, setGroupBg, showRows, togglePin, type Edit, type SidebarDoc, type SidebarGroup,
} from "@/lib/workspace.sidebar.ops.ts";
import { isLinkedWorktree, removeBlock, type WorktreeState } from "@/lib/workspace.worktree.ts";
import { neighboursOf } from "@/lib/workspace.sidebar.others.ts";
import { nodeById, removeProjectBlock, type GroupNode, type ProjectNode, type SidebarModel } from "@/lib/workspace.sidebar.model.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    actions: (name: string) => `${name} actions`, newChat: "New chat", pin: "Pin to top", unpin: "Unpin", move: "Move to group…", up: "Move up", down: "Move down", rename: "Rename…", resetName: "Reset name",
    unhide: (n: number) => `Show ${n} hidden worktree${n === 1 ? "" : "s"}`, hide: "Hide from sidebar", hid: (name: string) => `Hid “${name}” from the sidebar.`, removeWorktree: "Remove worktree…",
    copy: "Copy path", copied: "Copied the path.", copyFailed: (why: string) => `Could not copy the path: ${why}`, forget: "Remove from Workspace",
    moveToGroup: (name: string) => `Move ${name} to a group`, ungrouped: "Ungrouped", newGroup: "New group…", groupActions: (name: string) => `Group ${name} actions`,
    renameGroup: "Rename", color: "Change colour…", background: "Background…", deleteGroup: "Delete group", colorOf: (name: string) => `Colour of ${name}`, backgroundOf: (name: string) => `Background of ${name}`, none: "None",
    colors: { gray: "Gray", red: "Red", orange: "Orange", amber: "Amber", green: "Green", teal: "Teal", blue: "Blue", violet: "Violet", pink: "Pink" },
    tints: { "Soft red": "Soft red", "Soft orange": "Soft orange", "Soft amber": "Soft amber", "Soft yellow": "Soft yellow", "Soft green": "Soft green", "Soft teal": "Soft teal", "Soft sky": "Soft sky", "Soft blue": "Soft blue", "Soft violet": "Soft violet", "Soft pink": "Soft pink" },
  },
  {
    actions: (name) => `Menu ${name}`, newChat: "Chat baru", pin: "Sematkan di atas", unpin: "Lepas sematan", move: "Pindahkan ke grup…", up: "Naikkan", down: "Turunkan", rename: "Ganti nama…", resetName: "Setel ulang nama",
    unhide: (n) => `Tampilkan ${fmtInt(n)} worktree tersembunyi`, hide: "Sembunyikan dari sidebar", hid: (name) => `“${name}” disembunyikan dari sidebar.`, removeWorktree: "Hapus worktree…",
    copy: "Salin path", copied: "Path disalin.", copyFailed: (why) => `Path tidak bisa disalin: ${why}`, forget: "Keluarkan dari Workspace",
    moveToGroup: (name) => `Pindahkan ${name} ke grup`, ungrouped: "Tanpa grup", newGroup: "Grup baru…", groupActions: (name) => `Menu grup ${name}`,
    renameGroup: "Ganti nama", color: "Ganti warna…", background: "Latar…", deleteGroup: "Hapus grup", colorOf: (name) => `Warna ${name}`, backgroundOf: (name) => `Latar ${name}`, none: "Tanpa latar",
    colors: { gray: "Abu-abu", red: "Merah", orange: "Oranye", amber: "Kuning tua", green: "Hijau", teal: "Toska", blue: "Biru", violet: "Ungu", pink: "Merah muda" },
    tints: { "Soft red": "Merah lembut", "Soft orange": "Oranye lembut", "Soft amber": "Kuning tua lembut", "Soft yellow": "Kuning lembut", "Soft green": "Hijau lembut", "Soft teal": "Toska lembut", "Soft sky": "Biru langit lembut", "Soft blue": "Biru lembut", "Soft violet": "Ungu lembut", "Soft pink": "Merah muda lembut" },
  },
);

// Row menus of the projects tree: project (New chat, Pin, Move to group…, Move up/down; a worktree adds Hide and Remove…) and
// group (Rename, Change colour…, Move up/down, Delete). "Move to group…" and "Change colour…" open a second menu in place.
// A chat's menu is workspace.chat.menu.tsx.

export type MenuState =
  | { kind: "project"; at: { x: number; y: number }; node: ProjectNode }
  | { kind: "move"; at: { x: number; y: number }; node: ProjectNode }
  | { kind: "group"; at: { x: number; y: number }; g: GroupNode }
  | { kind: "color"; at: { x: number; y: number }; g: SidebarGroup }
  | { kind: "bg"; at: { x: number; y: number }; g: SidebarGroup };

interface Props {
  menu: MenuState | null; doc: SidebarDoc; model: SidebarModel; editable: boolean;
  setMenu: (m: MenuState | null) => void; apply: (edit: Edit) => void; onReorder: () => void;
  /** The open worktree menu's removal check. */ worktree: WorktreeState | null; onRemoveWorktree: (node: ProjectNode) => void;
  onHidden: (text: string, undo: Edit) => void;
  onNewChat: (root: string) => void; onNewGroup: (projects: string[]) => void; onRename: (groupId: string) => void; onDelete: (g: SidebarGroup) => void;
  /** Rename… and Remove from Workspace of a project row: the pane owns the dialog, Undo and Copy path's notice. */
  onRenameProject?: (node: ProjectNode) => void; onRemoveProject?: (node: ProjectNode) => void; onCopied?: (text: string) => void;
  /** Puts focus back on the row the menu was opened from. */ onClosed: () => void;
}

const sub = (fn: () => void) => () => setTimeout(fn, 0); // the first menu closes (popover toggle) before the second opens

export function SidebarMenus({ menu, doc, model, editable, setMenu, apply, onReorder, worktree, onRemoveWorktree, onHidden, onRenameProject, onRemoveProject, onCopied, onNewChat, onNewGroup, onRename, onDelete, onClosed }: Props) {
  if (!menu) return null;
  const t = SAY();
  const shown = model.flat.map((p) => p.root.id);
  let label = "";
  let items: MenuItem[] = [];
  if (menu.kind === "project") {
    const id = menu.node.root.id;
    const n = nodeById(model, id) ?? menu.node; // the row in this render's model: `menu.node` is from the render the menu was opened in
    const move = (d: -1 | 1) => { apply(moveProjectBy(id, d, neighboursOf(model, id), shown)); onReorder(); };
    label = t.actions(n.root.name);
    items = [
      { id: "new", label: t.newChat, icon: <SquarePen />, onSelect: () => onNewChat(id) },
      ...(editable ? [
        { id: "pin", label: n.pinned ? t.unpin : t.pin, icon: n.pinned ? <PinOff /> : <Pin />, onSelect: () => { apply(togglePin(id)); const u = pinUndo(id, n.pinned); onHidden(u.text, u.edit); } },
        { id: "move", label: t.move, icon: <FolderInput />, onSelect: sub(() => setMenu({ kind: "move", at: menu.at, node: n })) },
        { id: "up", label: t.up, icon: <ArrowUp />, hint: "⌥↑", onSelect: () => move(-1) },
        { id: "down", label: t.down, icon: <ArrowDown />, hint: "⌥↓", onSelect: () => move(1) },
        ...(onRenameProject ? [{ id: "rename", label: t.rename, icon: <TextCursorInput />, onSelect: () => onRenameProject(n) }] : []),
        ...(doc.alias[id] ? [{ id: "reset", label: t.resetName, icon: <Undo2 />, onSelect: () => apply(setAlias(id, null)) }] : []),
        ...(n.hiddenWorktrees.length ? [{ id: "unhide", label: t.unhide(n.hiddenWorktrees.length), icon: <Eye />, onSelect: () => apply(showRows(n.hiddenWorktrees)) }] : []),
        ...(isLinkedWorktree(n) ? [
          { id: "hide", label: t.hide, icon: <EyeOff />, onSelect: () => { apply(hideRows([id])); onHidden(t.hid(n.git?.branch ?? n.root.name), showRows([id])); } },
          { id: "remove", label: t.removeWorktree, icon: <Trash2 />, danger: true, disabled: removeBlock(worktree, id), onSelect: () => onRemoveWorktree(n) },
        ] : []),
      ] : []),
      { id: "copy", label: t.copy, icon: <Copy />, onSelect: () => { navigator.clipboard.writeText(n.root.path_display).then(() => onCopied?.(SAY().copied), (e: unknown) => onCopied?.(SAY().copyFailed((e as Error).message))); } },
      ...(editable && onRemoveProject ? [{ id: "forget", label: t.forget, icon: <FolderX />, separated: true, disabled: removeProjectBlock(n) ?? undefined, onSelect: () => onRemoveProject(n) }] : []),
    ];
  } else if (menu.kind === "move") {
    const id = menu.node.root.id;
    const cur = doc.member[id] ?? null;
    label = t.moveToGroup(menu.node.root.name);
    const moveTo = (group: string | null) => { if (group === cur) return; const u = tagUndo(doc, id, group, t.ungrouped); apply(setGroup(id, group)); onHidden(u.text, u.edit); };
    items = [
      ...doc.groups.map((g) => ({ id: g.id, label: g.name, icon: cur === g.id ? <Check /> : <Folders className={SWATCH_TEXT[g.color]} />, onSelect: () => moveTo(g.id) })),
      { id: "none", label: t.ungrouped, icon: cur === null ? <Check /> : <Folders className="text-muted-foreground" />, onSelect: () => moveTo(null) },
      { id: "new", label: t.newGroup, icon: <Plus />, onSelect: () => onNewGroup([id]) },
    ];
  } else if (menu.kind === "group" && menu.g.group) {
    const g = menu.g.group;
    const shownGroups = model.groups.flatMap((x) => (x.group ? [x.group.id] : []));
    label = t.groupActions(g.name);
    items = [
      { id: "rename", label: t.renameGroup, icon: <Pencil />, hint: "F2", onSelect: () => onRename(g.id) },
      { id: "color", label: t.color, icon: <Palette />, onSelect: sub(() => setMenu({ kind: "color", at: menu.at, g })) },
      { id: "bg", label: t.background, icon: <PaintBucket />, onSelect: sub(() => setMenu({ kind: "bg", at: menu.at, g })) },
      { id: "up", label: t.up, icon: <ArrowUp />, hint: "⌥↑", onSelect: () => apply(moveGroupBy(g.id, -1, shownGroups)) },
      { id: "down", label: t.down, icon: <ArrowDown />, hint: "⌥↓", onSelect: () => apply(moveGroupBy(g.id, 1, shownGroups)) },
      { id: "delete", label: t.deleteGroup, icon: <Trash2 />, separated: true, onSelect: () => onDelete(g) },
    ];
  } else if (menu.kind === "color") {
    const g = menu.g;
    label = t.colorOf(g.name);
    items = GROUP_COLORS.map((c) => ({ id: c, label: t.colors[c],icon: g.color === c ? <Check /> : <span aria-hidden className={cn("size-3 rounded-full", SWATCH[c])} />, onSelect: () => apply(recolorGroup(g.id, c)) }));
  } else if (menu.kind === "bg") {
    const g = menu.g;
    label = t.backgroundOf(g.name);
    items = [
      { id: "none", label: t.none,icon: !g.bg ? <Check /> : <Circle />, onSelect: () => apply(setGroupBg(g.id, null)) },
      ...GROUP_BG_PALETTE.map((c) => ({ id: c.hex, label: t.tints[c.name],icon: g.bg === c.hex ? <Check /> : <span aria-hidden style={{ background: c.hex }} className="size-3 rounded-full border" />, onSelect: () => apply(setGroupBg(g.id, c.hex)) })),
    ];
  }
  if (!items.length) return null;
  return <ContextMenu key={`${menu.kind}:${menu.at.x}:${menu.at.y}`} at={menu.at} label={label} items={items} onClose={(() => { let done = false; return () => { if (!done) { done = true; setMenu(null); onClosed(); } }; })()} />;
}
