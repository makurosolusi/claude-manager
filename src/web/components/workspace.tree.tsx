import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { ArrowUpDown, AtSign, ChevronRight, Copy, Download, Ellipsis, ExternalLink, FilePlus, FolderPlus, Info, ListCollapse, LoaderCircle, Pencil, RefreshCw, Search, Trash2, TriangleAlert, Upload, X } from "lucide-react";
import { ContextMenu, type MenuItem } from "@/components/workspace.context.menu.tsx";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { InfoPanel } from "@/components/files.info.panel.tsx";
import { formatSize, loadSort, pickSort, saveSort, sortItems, type Sort, type SortKey } from "@/lib/files.sort.ts";
import { BadgeChip } from "@/components/workspace.tabs.tsx";
import { useBadges, useClaudeFeed } from "@/lib/workspace.badges.ts";
import { IconButton, Skeleton } from "@/components/workspace.panel.ui.tsx";
import { UploadList, useTreeOps, useUploads } from "@/components/workspace.tree.ops.tsx";
import { SelectionBar, useTreeSelection } from "@/components/workspace.tree.select.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { makeDragOut } from "@/lib/workspace.drag.out.ts";
import { useDownloading } from "@/lib/workspace.downloading.ts";
import { parentOf, readText, whyFailed, type TreeItem } from "@/lib/workspace.files.ts";
import type { Mention } from "@/lib/workspace.mention.ts";
import { DEFAULT_IGNORED, filterRows, flatten, parseIgnore, useTreeState, type Row } from "@/lib/workspace.tree.ts";

const FOCUS = "focus-ring-inset";
const keyOf = (r: Row) => (r.type === "item" ? r.item.path : r.key);
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
const indent = (depth: number) => ({ paddingLeft: `${8 + depth * 12}px` });

interface Props {
  root: string;
  /** The file open in the editor (highlighted). */
  current: string | null;
  onOpenFile: (path: string) => void;
  onMention: (path: string) => void;
  /** The selection bar's "Mention in chat": the same as dropping the selection on the chat. */
  onMentionItems: (items: Mention[]) => void;
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
  /** A short "done" message for the panel toast. */
  onToast: (text: string) => void;
}

/** Folder names to mute: the fixed list plus the plain names in the project's `.gitignore`. `present` is whether the root listing
 *  has one (no request, so no 404 in the console, when it does not; a file past the first page is not read). */
function useIgnored(root: string, present: boolean): ReadonlySet<string> {
  const [names, setNames] = useState<ReadonlySet<string>>(DEFAULT_IGNORED);
  useEffect(() => {
    let alive = true;
    setNames(DEFAULT_IGNORED);
    if (!present) return;
    // An unreadable file leaves the fixed list; the tree works the same either way.
    readText(root, ".gitignore").then((f) => alive && setNames(new Set([...DEFAULT_IGNORED, ...parseIgnore(f.text)])), () => alive && setNames(DEFAULT_IGNORED));
    return () => { alive = false; };
  }, [root, present]);
  return names;
}

/** The Files tab: icon toolbar and filter, a lazy tree (arrows, Enter, F2, Delete, Shift+F10 menu), row kebab and right-click menu, drag-and-drop upload,
 *  VS Code-style multi-select (⌘/Ctrl/Shift-click, Space, Shift+arrows, ⌘A, Esc; long-press on touch) and dragging rows into the chat. */
export function FileTree({ root, current, onOpenFile, onMention, onMentionItems, onRenamed, onDeleted, onToast }: Props) {
  const badgeOf = useBadges(root);
  useClaudeFeed(root);
  const tree = useTreeState(root);
  const ignored = useIgnored(root, tree.dirs[""]?.items.some((i) => i.name === ".gitignore" && i.kind === "file") ?? false);
  const [sort, setSort] = useState<Sort>(() => loadSort());
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null);
  const [infoPath, setInfoPath] = useState<string | null>(null);
  // The server pages in name order; each loaded page is re-sorted here (a later page can still land out of order).
  const dirs = useMemo(() => Object.fromEntries(Object.entries(tree.dirs).map(([k, d]) => [k, { ...d, items: sortItems(d.items, sort) }])), [tree.dirs, sort]);
  const treeRows = useMemo(() => flatten(dirs, tree.open, ignored), [dirs, tree.open, ignored]);
  const chooseSort = (key: SortKey) => setSort((cur) => { const next = pickSort(cur, key); saveSort(next); return next; });
  const sortItem = (key: SortKey, label: string) => ({ id: `sort-${key}`, label, hint: sort.key === key ? (sort.dir === "asc" ? "↑" : "↓") : undefined, icon: <ArrowUpDown />, onSelect: () => chooseSort(key) });
  const uid = useId();
  const [focus, setFocus] = useState<string | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ item: TreeItem; x: number; y: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dragOut = useMemo(() => makeDragOut(root), [root]);

  const uploads = useUploads(root, (d, name) => { tree.load(d); onToast(`Uploaded ${name}`); });

  // While filtering, every folder loaded so far is searched, open or not.
  const rows = useMemo(() => (query.trim() ? filterRows(flatten(dirs, new Set(Object.keys(dirs)), ignored), query) : treeRows), [query, dirs, treeRows, ignored]);
  const active = rows.find((r) => keyOf(r) === focus) ?? rows[0];
  const activeItem = active?.type === "item" ? active.item : undefined;
  const sel = useTreeSelection(rows);
  // A rename moves paths the selection holds: start over. A delete only drops what it removed.
  const ops = useTreeOps({ root, refresh: (d) => tree.load(d), expand: tree.expand, onOpenFile, onRenamed: (from, to) => { sel.clear(); onRenamed(from, to); }, onDeleted: (p) => { sel.prune(p); onDeleted(p); } });
  const downloads = useDownloading(root, ops.say);
  /** Folder that new things go into: the focused folder, the focused file's folder, else the project root. */
  const targetDir = activeItem ? (activeItem.kind === "dir" ? activeItem.path : parentOf(activeItem.path)) : "";
  const focusRow = (key: string) => requestAnimationFrame(() => document.getElementById(`${uid}-${key}`)?.focus());
  const move = (r: Row | undefined) => { if (r) { setFocus(keyOf(r)); focusRow(keyOf(r)); } };
  const activate = (r: Row) => {
    if (r.type === "status") { if (r.kind === "more") tree.load(r.dir, true); else if (r.kind === "error") tree.load(r.dir); return; }
    if (r.item.kind === "dir") tree.expand(r.item.path, !r.expanded);
    else if (r.item.kind === "file") onOpenFile(r.item.path);
  };
  const openMenu = (item: TreeItem, x: number, y: number) => { setFocus(item.path); setMenu({ item, x, y }); };
  const menuAtRow = (item: TreeItem) => {
    const r = document.getElementById(`${uid}-${item.path}`)?.getBoundingClientRect();
    if (r) openMenu(item, r.left + 24, r.bottom);
  };

  const onKey = (e: KeyboardEvent) => {
    if (!active || sel.onKey(e)) return;
    const item = active.type === "item" ? active : undefined;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "i" && item && item.item.kind !== "blocked") { e.preventDefault(); setInfoPath(item.item.path); return; }
    if (e.altKey || e.ctrlKey || (e.metaKey && e.key !== "Backspace")) return;
    const i = rows.indexOf(active);
    const handled = (fn: () => void) => { e.preventDefault(); fn(); };
    /** Arrow: moves the focus; with Shift the selection runs from its anchor to the new row. */
    const step = (r: Row | undefined) => { move(r); if (e.shiftKey && r?.type === "item") sel.extend(keyOf(active), r.item.path); };
    // Delete acts on the whole selection only when the focused row is part of it.
    const toDelete = item && sel.selected.length > 1 && sel.sel.keys.has(item.item.path) ? sel.selected : item ? [item.item] : [];
    switch (e.key) {
      case "ArrowDown": return handled(() => step(rows[Math.min(i + 1, rows.length - 1)]));
      case "ArrowUp": return handled(() => step(rows[Math.max(i - 1, 0)]));
      case "Home": return handled(() => move(rows[0]));
      case "End": return handled(() => move(rows.at(-1)));
      case "ArrowRight": if (item?.item.kind === "dir") return handled(() => (item.expanded ? move(rows[i + 1]) : tree.expand(item.item.path, true))); return;
      case "ArrowLeft": return handled(() => {
        if (item?.item.kind === "dir" && item.expanded) tree.expand(item.item.path, false);
        else move(rows.find((r) => r.type === "item" && r.item.path === (item ? item.parent : (active as Extract<Row, { type: "status" }>).dir)));
      });
      case "Enter": return handled(() => activate(active));
      case " ": return handled(() => (item && sel.byKey.has(item.item.path) ? sel.toggle(item.item.path) : activate(active)));
      case "F2": if (item && item.item.kind !== "blocked") return handled(() => ops.ask({ kind: "rename", item: item.item })); return;
      case "Delete": case "Backspace": if (item && item.item.kind !== "blocked") return handled(() => ops.ask({ kind: "delete", items: toDelete })); return;
      case "ContextMenu": case "F10": if (item && item.item.kind !== "blocked" && (e.key === "ContextMenu" || e.shiftKey)) return handled(() => menuAtRow(item.item)); return;
    }
  };

  /** The selection's row props plus the drag-out to Finder: a link is minted on hover or press, and a drag of just this row carries it as `DownloadURL`. */
  const rowProps = (item: TreeItem, open: () => void, menu: (e: MouseEvent) => void) => {
    const base = sel.rowProps(item, open, menu);
    if (!("onDragStart" in base)) return base; // a link out of the project: nothing to drag
    return {
      ...base,
      onMouseEnter: () => dragOut.hover(item),
      onMouseLeave: dragOut.leave,
      onMouseDown: () => dragOut.press(item),
      onDragStart: (e: DragEvent) => {
        base.onDragStart(e);
        if (!(sel.sel.keys.has(item.path) && sel.selected.length > 1)) dragOut.apply(e.dataTransfer, item); // Chromium saves one item per drag
      },
      onDragEnd: () => { base.onDragEnd(); dragOut.done(item); },
    };
  };

  const menuItems = (item: TreeItem): MenuItem[] => {
    const mentionPath = item.kind === "dir" ? `${item.path}/` : item.path;
    const copy = () => navigator.clipboard.writeText(item.path).then(() => onToast("Copied path"), (e: unknown) => ops.say(`Could not copy the path: ${whyFailed(e)}`));
    return [
      item.kind === "file"
        ? { id: "open", label: "Open", icon: <ExternalLink />, onSelect: () => onOpenFile(item.path) }
        : { id: "open", label: tree.open.has(item.path) ? "Collapse" : "Expand", icon: <ChevronRight />, onSelect: () => tree.expand(item.path, !tree.open.has(item.path)) },
      { id: "mention", label: "Mention in chat", icon: <AtSign />, onSelect: () => onMention(mentionPath) },
      { id: "copy", label: "Copy path", icon: <Copy />, onSelect: () => void copy() },
      { id: "download", label: item.kind === "dir" ? "Download as zip" : "Download", icon: <Download />, onSelect: () => downloads.start(item.path) },
      { id: "info", label: "Info", hint: /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘I" : "Ctrl+I", icon: <Info />, onSelect: () => setInfoPath(item.path) },
      { id: "rename", label: "Rename", hint: "F2", icon: <Pencil />, onSelect: () => ops.ask({ kind: "rename", item }) },
      { id: "delete", label: "Delete", hint: "Del", icon: <Trash2 />, danger: true, onSelect: () => ops.ask({ kind: "delete", items: [item] }) },
    ];
  };

  // Files dropped here go into the folder under the pointer. The chat composer also listens on the window for files, so these stop at the tree.
  const dropTarget = (e: DragEvent) => (e.target as HTMLElement).closest<HTMLElement>("[data-dir]")?.dataset.dir ?? targetDir;
  const drag = (e: DragEvent) => { if (!hasFiles(e)) return; e.stopPropagation(); e.preventDefault(); setDropDir(dropTarget(e)); };
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.stopPropagation();
    e.preventDefault();
    setDropDir(null);
    void uploads.add([...e.dataTransfer.files], dropTarget(e));
  };

  const { selected } = sel;
  const copyPaths = () => navigator.clipboard.writeText(selected.map((i) => i.path).join("\n")).then(() => onToast(`Copied ${selected.length} paths`), (e: unknown) => ops.say(`Could not copy the paths: ${whyFailed(e)}`));
  const loadingRoot = !tree.dirs[""] || (tree.dirs[""].loading && tree.dirs[""].items.length === 0);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onDragEnter={drag} onDragOver={drag} onDragLeave={(e) => { if (hasFiles(e)) { e.stopPropagation(); if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropDir(null); } }} onDrop={drop}>
      <div className="flex h-10 flex-none items-center gap-1 border-b px-2 max-sm:h-14">
        <label className="relative flex min-w-0 flex-1 items-center">
          <span className="sr-only">Filter files</span>
          <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); setQuery(""); } }} placeholder="Filter files" autoComplete="off" spellCheck={false}
            className="h-7 w-full min-w-0 rounded-md border border-transparent bg-muted/60 pr-2 pl-7 text-[13px] outline-hidden placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background max-sm:h-11 max-sm:text-base [&::-webkit-search-cancel-button]:hidden" />
        </label>
        <div role="toolbar" aria-label="File actions" className="flex flex-none items-center">
          <IconButton label="New file" onClick={() => ops.ask({ kind: "file", dir: targetDir })}><FilePlus aria-hidden /></IconButton>
          <IconButton label="New folder" onClick={() => ops.ask({ kind: "folder", dir: targetDir })}><FolderPlus aria-hidden /></IconButton>
          <IconButton label="Upload" onClick={() => picker.current?.click()}><Upload aria-hidden /></IconButton>
          <IconButton label="Refresh" onClick={tree.refresh}><RefreshCw aria-hidden /></IconButton>
          <IconButton label="Sort" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setSortMenu({ x: b.right - 208, y: b.bottom + 2 }); }}><ArrowUpDown aria-hidden /></IconButton>
          <IconButton label="Collapse all" onClick={tree.collapseAll}><ListCollapse aria-hidden /></IconButton>
        </div>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { void uploads.add([...(e.target.files ?? [])], targetDir); e.target.value = ""; }} />
      </div>
      {(sel.selectMode || selected.length > 1) && (
        <SelectionBar count={selected.length} onClear={sel.clear} onCopy={() => void copyPaths()} onDelete={() => ops.ask({ kind: "delete", items: selected })}
          onMention={() => { onMentionItems(sel.mentions()); sel.clear(); }} />
      )}
      {ops.note && <p role="status" className="flex items-start gap-2 border-b bg-tone-info-bg px-3 py-2 text-xs text-tone-info-fg"><span className="flex-1">{ops.note}</span><button type="button" aria-label="Dismiss" onClick={ops.dismissNote} className={`inline-flex size-6 items-center justify-center rounded ${FOCUS} max-sm:size-11`}><X aria-hidden className="size-3.5" /></button></p>}
      <UploadList items={uploads.items} onDismiss={uploads.dismiss} />
      {loadingRoot ? <Skeleton label="Loading files…" rows={8} /> : (
        <div role="tree" aria-label="Project files" aria-multiselectable onKeyDown={onKey} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto py-1" data-dir="">
          {query.trim() && rows.length === 0 && <p className="px-3 py-2 text-[13px] text-muted-foreground">No files match "{query.trim()}" in the folders opened so far.</p>}
          {rows.map((r) => {
            const key = keyOf(r);
            const selected = key === (active ? keyOf(active) : undefined);
            const base = `group/row relative flex w-full min-w-0 cursor-pointer items-center gap-1.5 pr-2 text-left text-[13px] select-none h-7 max-lg:h-11 ${FOCUS}`;
            if (r.type === "status") {
              return (
                <div key={key} id={`${uid}-${key}`} role="treeitem" aria-level={r.depth + 1} aria-selected={false} tabIndex={selected ? 0 : -1} onFocus={() => setFocus(key)} onClick={() => { setFocus(key); activate(r); }} style={indent(r.depth + 1)} className={`${base} text-muted-foreground hover:bg-accent/60`}>
                  {r.kind === "loading" && <span className="h-3 w-24 rounded bg-muted motion-safe:animate-pulse" aria-label="Loading…" />}
                  {r.kind === "empty" && <span className="italic">Empty folder</span>}
                  {r.kind === "more" && <span className="text-foreground underline underline-offset-2">Show more</span>}
                  {r.kind === "error" && <><TriangleAlert aria-hidden className="size-4 shrink-0 text-tone-danger-fg" /><span className="min-w-0 flex-1 truncate text-tone-danger-fg">{r.text}</span><span className="underline">Retry</span></>}
                </div>
              );
            }
            const { item } = r;
            const isCurrent = current === item.path;
            const usable = item.kind !== "blocked";
            const picked = sel.sel.keys.has(key);
            return (
              <div
                key={key} id={`${uid}-${key}`} role="treeitem" aria-level={r.depth + 1}
                aria-expanded={item.kind === "dir" ? r.expanded : undefined} aria-selected={picked} aria-current={isCurrent || undefined} aria-disabled={!usable || undefined} aria-busy={downloads.busy.has(item.path) || undefined}
                data-dir={item.kind === "dir" ? item.path : r.parent} tabIndex={selected ? 0 : -1}
                title={usable ? item.path : "This item points outside the project, so it can't be opened."}
                onFocus={() => setFocus(key)}
                {...rowProps(item, () => activate(r), (e: MouseEvent) => openMenu(item, e.clientX, e.clientY))}
                style={indent(r.depth)}
                className={`${base} ${picked ? "bg-primary/15 text-foreground" : isCurrent ? "bg-accent font-medium text-foreground" : "hover:bg-accent/60"} ${isCurrent ? "font-medium" : ""} ${item.kind === "dir" && dropDir === item.path ? "bg-primary/10 ring-1 ring-primary ring-inset" : ""} ${r.ignored || !usable ? "text-muted-foreground" : ""}`}
              >
                {item.kind === "dir" ? <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${r.expanded ? "rotate-90" : ""}`} /> : <span aria-hidden className="size-3.5 shrink-0" />}
                <FileIcon name={item.name} kind={item.kind} open={r.expanded} muted={r.ignored} />
                <Truncate className="min-w-0 flex-1">{item.name}</Truncate>
                {item.kind === "file" && <BadgeChip badge={badgeOf(item.path)} />}
                {item.kind === "file" && item.size !== null && <span className="flex-none text-right text-xs text-muted-foreground tabular-nums">{formatSize(item.size)}</span>}
                {downloads.busy.has(item.path) && <span role="status" className="inline-flex flex-none items-center gap-1 text-xs text-muted-foreground"><LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" />Downloading…</span>}
                {usable && (
                  <button type="button" tabIndex={-1} aria-label={`Actions for ${item.name}`} aria-haspopup="menu"
                    onClick={(e) => { e.stopPropagation(); const b = e.currentTarget.getBoundingClientRect(); openMenu(item, b.right - 208, b.bottom + 2); }}
                    className={`inline-flex size-6 flex-none items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground max-lg:size-9 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 ${menu?.item.path === item.path ? "[@media(hover:hover)]:opacity-100" : ""}`}>
                    <Ellipsis aria-hidden className="size-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <ContextMenu at={menu} label={menu ? `Actions for ${menu.item.name}` : "Actions"} items={menu ? menuItems(menu.item) : []} onClose={() => { const p = menu?.item.path; setMenu(null); if (p) focusRow(p); }} />
      <ContextMenu at={sortMenu} label="Sort files" items={[sortItem("name", "Name"), sortItem("size", "Size"), sortItem("modified", "Date modified")]} onClose={() => setSortMenu(null)} />
      <InfoPanel root={root} path={infoPath} onClose={() => setInfoPath(null)} onToast={onToast} />
      {dropDir !== null && (
        <div role="presentation" className="pointer-events-none absolute inset-x-0 bottom-0 top-10 flex items-end justify-center p-4">
          <p className="rounded-lg border border-dashed border-primary bg-card px-4 py-2 text-[13px] font-medium shadow-md">Drop to upload into {dropDir || "the project folder"}</p>
        </div>
      )}
      {ops.dialogs}
      {sel.preview}
    </div>
  );
}
