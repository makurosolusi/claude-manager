import { AtSign, ChevronRight, ClipboardPaste, Copy, CopyPlus, Download, ExternalLink, FilePlus, FolderOpen, FolderPlus, Globe, Info, Pencil, Route, Trash2 } from "lucide-react";
import type { MenuItem } from "@/components/workspace.context.menu.tsx";
import { absolutePathOf, browserTypeOf, hostActionsAvailable, relativePathOf, targetDirOf } from "@/lib/workspace.files.menu.ts";
import type { TreeItem } from "@/lib/workspace.files.ts";

/** What the menu of one row needs from the tree; every entry only calls one of these. */
export interface MenuContext {
  item: TreeItem;
  root: string;
  /** Whether the dashboard is opened on the computer that runs claude-manager (null = not known yet). */
  local: boolean | null;
  mac: boolean;
  expanded: boolean;
  canPaste: boolean;
  copyText: (text: string, done: string) => void;
  open: () => void;
  toggle: () => void;
  openInBrowser: () => void;
  create: (kind: "file" | "folder", dir: string) => void;
  copy: () => void;
  paste: (dir: string) => void;
  duplicate: () => void;
  hostOpen: (action: "reveal" | "open") => void;
  mention: () => void;
  download: () => void;
  info: () => void;
  rename: () => void;
  remove: () => void;
}

/** Shortcut label: ⌘⌥C on a Mac, Ctrl+Alt+C elsewhere. */
export const shortcut = (mac: boolean, key: string, opts: { alt?: boolean; shift?: boolean } = {}): string =>
  mac ? `⌘${opts.alt ? "⌥" : ""}${opts.shift ? "⇧" : ""}${key}` : `Ctrl+${opts.alt ? "Alt+" : ""}${opts.shift ? "Shift+" : ""}${key}`;

/** The choices a row's menu opens with, in this order; every other entry waits under "More". */
const FIRST: Record<"file" | "dir", readonly string[]> = {
  file: ["open", "mention", "download", "copy", "rename", "delete"],
  dir: ["open", "new-file", "new-folder", "mention", "rename", "delete"],
};

/** The right-click / "…" menu of a row: the six usual choices, and the rest (paths, paste, view, host-only reveal and open) under More. */
export function menuItemsFor(c: MenuContext): MenuItem[] {
  const { item } = c;
  const isFile = item.kind === "file";
  const dir = targetDirOf(item);
  const browser = isFile && browserTypeOf(item.name) !== null;
  const host = hostActionsAvailable(c.local);
  const items: (MenuItem | false)[] = [
    isFile
      ? { id: "open", label: "Open", icon: <ExternalLink />, onSelect: c.open }
      : { id: "open", label: c.expanded ? "Collapse" : "Expand", icon: <ChevronRight />, onSelect: c.toggle },
    browser && { id: "browser", label: "Open in Browser", icon: <Globe />, onSelect: c.openInBrowser },
    { id: "new-file", label: "New File", icon: <FilePlus />, onSelect: () => c.create("file", dir) },
    { id: "new-folder", label: "New Folder", icon: <FolderPlus />, onSelect: () => c.create("folder", dir) },
    { id: "copy", label: "Copy", hint: shortcut(c.mac, "C"), icon: <Copy />, onSelect: c.copy },
    { id: "paste", label: "Paste", hint: shortcut(c.mac, "V"), icon: <ClipboardPaste />, onSelect: () => c.paste(dir), ...(c.canPaste ? {} : { disabled: "Copy something first." }) },
    { id: "duplicate", label: "Duplicate", icon: <CopyPlus />, onSelect: c.duplicate },
    { id: "copy-path", label: "Copy Path", hint: shortcut(c.mac, "C", { alt: true }), icon: <Route />, onSelect: () => c.copyText(absolutePathOf(c.root, item.path), "Copied path") },
    { id: "copy-rel", label: "Copy Relative Path", hint: shortcut(c.mac, "C", { alt: true, shift: true }), icon: <Route />, onSelect: () => c.copyText(relativePathOf(item), "Copied relative path") },
    host && { id: "reveal", label: c.mac ? "Reveal in Finder" : "Reveal in file manager", icon: <FolderOpen />, onSelect: () => c.hostOpen("reveal") },
    host && isFile && { id: "open-default", label: "Open in default app", icon: <ExternalLink />, onSelect: () => c.hostOpen("open") },
    { id: "mention", label: "Mention in chat", icon: <AtSign />, onSelect: c.mention },
    { id: "download", label: item.kind === "dir" ? "Download as zip" : "Download", icon: <Download />, onSelect: c.download },
    { id: "info", label: "Info", hint: shortcut(c.mac, "I"), icon: <Info />, onSelect: c.info },
    { id: "rename", label: "Rename", hint: "F2", icon: <Pencil />, onSelect: c.rename },
    { id: "delete", label: "Delete", hint: "Del", icon: <Trash2 />, danger: true, onSelect: c.remove },
  ];
  const first = FIRST[isFile ? "file" : "dir"];
  const all = items.filter((i): i is MenuItem => i !== false);
  return [...first.flatMap((id) => all.find((i) => i.id === id) ?? []), ...all.filter((i) => !first.includes(i.id)).map((i) => ({ ...i, more: true }))];
}
