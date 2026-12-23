import { AtSign, ChevronRight, ClipboardPaste, Copy, CopyPlus, Download, ExternalLink, FilePlus, FolderOpen, FolderPlus, Globe, Info, Pencil, Route, Trash2 } from "lucide-react";
import type { MenuItem } from "@/components/workspace.context.menu.tsx";
import { absolutePathOf, browserTypeOf, hostActionsAvailable, relativePathOf, targetDirOf } from "@/lib/workspace.files.menu.ts";
import type { TreeItem } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    ctrl: "Ctrl+", alt: "Alt+", shift: "Shift+", del: "Del",
    open: "Open", collapse: "Collapse", expand: "Expand", browser: "Open in Browser", newFile: "New File", newFolder: "New Folder",
    copy: "Copy", paste: "Paste", copyFirst: "Copy something first.", duplicate: "Duplicate", copyPath: "Copy Path", copiedPath: "Copied path",
    copyRelative: "Copy Relative Path", copiedRelative: "Copied relative path", finder: "Reveal in Finder", fileManager: "Reveal in file manager",
    defaultApp: "Open in default app", mention: "Mention in chat", zip: "Download as zip", download: "Download", info: "Info", rename: "Rename", remove: "Delete",
  },
  {
    ctrl: "Ctrl+", alt: "Alt+", shift: "Shift+", del: "Del",
    open: "Buka", collapse: "Ciutkan", expand: "Bentangkan", browser: "Buka di browser", newFile: "File baru", newFolder: "Folder baru",
    copy: "Salin", paste: "Tempel", copyFirst: "Salin sesuatu dulu.", duplicate: "Duplikat", copyPath: "Salin path", copiedPath: "Path disalin",
    copyRelative: "Salin path relatif", copiedRelative: "Path relatif disalin", finder: "Tampilkan di Finder", fileManager: "Tampilkan di pengelola file",
    defaultApp: "Buka di aplikasi bawaan", mention: "Sebut di chat", zip: "Unduh sebagai zip", download: "Unduh", info: "Info", rename: "Ganti nama", remove: "Hapus",
  },
);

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
  mac ? `⌘${opts.alt ? "⌥" : ""}${opts.shift ? "⇧" : ""}${key}` : `${SAY().ctrl}${opts.alt ? SAY().alt : ""}${opts.shift ? SAY().shift : ""}${key}`;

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
  const t = SAY();
  const items: (MenuItem | false)[] = [
    isFile
      ? { id: "open", label: t.open, icon: <ExternalLink />, onSelect: c.open }
      : { id: "open", label: c.expanded ? t.collapse : t.expand, icon: <ChevronRight />, onSelect: c.toggle },
    browser && { id: "browser", label: t.browser, icon: <Globe />, onSelect: c.openInBrowser },
    { id: "new-file", label: t.newFile, icon: <FilePlus />, onSelect: () => c.create("file", dir) },
    { id: "new-folder", label: t.newFolder, icon: <FolderPlus />, onSelect: () => c.create("folder", dir) },
    { id: "copy", label: t.copy, hint: shortcut(c.mac, "C"), icon: <Copy />, onSelect: c.copy },
    { id: "paste", label: t.paste, hint: shortcut(c.mac, "V"), icon: <ClipboardPaste />, onSelect: () => c.paste(dir), ...(c.canPaste ? {} : { disabled: t.copyFirst }) },
    { id: "duplicate", label: t.duplicate, icon: <CopyPlus />, onSelect: c.duplicate },
    { id: "copy-path", label: t.copyPath, hint: shortcut(c.mac, "C", { alt: true }), icon: <Route />, onSelect: () => c.copyText(absolutePathOf(c.root, item.path), t.copiedPath) },
    { id: "copy-rel", label: t.copyRelative, hint: shortcut(c.mac, "C", { alt: true, shift: true }), icon: <Route />, onSelect: () => c.copyText(relativePathOf(item), t.copiedRelative) },
    host && { id: "reveal", label: c.mac ? t.finder : t.fileManager, icon: <FolderOpen />, onSelect: () => c.hostOpen("reveal") },
    host && isFile && { id: "open-default", label: t.defaultApp, icon: <ExternalLink />, onSelect: () => c.hostOpen("open") },
    { id: "mention", label: t.mention, icon: <AtSign />, onSelect: c.mention },
    { id: "download", label: item.kind === "dir" ? t.zip : t.download, icon: <Download />, onSelect: c.download },
    { id: "info", label: t.info, hint: shortcut(c.mac, "I"), icon: <Info />, onSelect: c.info },
    { id: "rename", label: t.rename, hint: "F2", icon: <Pencil />, onSelect: c.rename },
    { id: "delete", label: t.remove, hint: t.del, icon: <Trash2 />, danger: true, onSelect: c.remove },
  ];
  const first = FIRST[isFile ? "file" : "dir"];
  const all = items.filter((i): i is MenuItem => i !== false);
  return [...first.flatMap((id) => all.find((i) => i.id === id) ?? []), ...all.filter((i) => !first.includes(i.id)).map((i) => ({ ...i, more: true }))];
}
