import { Fragment, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import { ChevronRight, Ellipsis, FilePlus, FolderPlus, ListCollapse, RefreshCw, Search, TriangleAlert, Upload, X } from "lucide-react";
import { ContextMenu } from "@/components/workspace.context.menu.tsx";
import { useTreeClip } from "@/components/workspace.tree.clip.ts";
import { NewItemRow, useInlineCreate } from "@/components/workspace.tree.create.tsx";
import { menuItemsFor } from "@/components/workspace.tree.menu.tsx";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { absolutePathOf, copyTargets, dropPlan, relativePathOf, shouldRefocusRow, targetDirOf } from "@/lib/workspace.files.menu.ts";
import { hostOpenItem, openInBrowser } from "@/lib/workspace.files.view.ts";
import { useIgnored } from "@/lib/workspace.tree.ignored.ts";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { InfoPanel } from "@/components/files.info.panel.tsx";
import { DownloadingCell, SizeCell, SortButton, useSortedDirs } from "@/components/files.tree.cells.tsx";
import { BadgeChip } from "@/components/workspace.tabs.tsx";
import { useBadges, useClaudeFeed } from "@/lib/workspace.badges.ts";
import { IconButton, Skeleton } from "@/components/workspace.panel.ui.tsx";
import { UploadList, useTreeOps, useUploads } from "@/components/workspace.tree.ops.tsx";
import { SelectionBar, useTreeSelection } from "@/components/workspace.tree.select.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { makeDragOut } from "@/lib/workspace.drag.out.ts";
import { useDownloading } from "@/lib/workspace.downloading.ts";
import { whyFailed, type TreeItem } from "@/lib/workspace.files.ts";
import type { Mention } from "@/lib/workspace.mention.ts";
import { SearchResults } from "@/components/workspace.tree.search.tsx";
import { mergeHits, parentsOf, useProjectSearch, type SearchHit } from "@/lib/workspace.files.search.ts";
import { filterRows, flatten, useTreeState, type Row } from "@/lib/workspace.tree.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    uploaded: (path: string) => `Uploaded ${path}`,
    noCopy: (why: string) => `Could not copy: ${why}`,
    copiedPath: "Copied path", copiedRelative: "Copied relative path",
    copiedPaths: (n: number) => `Copied ${n} paths`,
    noCopyPaths: (why: string) => `Could not copy the paths: ${why}`,
    filter: "Filter files",
    actions: "File actions",
    newFile: "New file", newFolder: "New folder", upload: "Upload", refresh: "Refresh", collapseAll: "Collapse all",
    dismiss: "Dismiss",
    loadingFiles: "Loading files…",
    tree: "Project files",
    loading: "Loading…",
    emptyFolder: "Empty folder",
    more: "Show more",
    retry: "Retry",
    outside: "This item points outside the project, so it can't be opened.",
    actionsFor: (name: string) => `Actions for ${name}`,
    menu: "Actions",
    dropChoose: "Drop, then choose the folder",
    dropInto: (dir: string) => `Drop to upload into ${dir || "the project folder"}`,
    uploadTo: "Upload to",
    uploadWhat: (name: string | null, n: number) => `Upload ${name ?? `${n} files`} to:`,
    root: "Project root",
    cancel: "Cancel",
  },
  {
    uploaded: (path) => `${path} di-upload`,
    noCopy: (why) => `Gagal menyalin: ${why}`,
    copiedPath: "Path disalin", copiedRelative: "Path relatif disalin",
    copiedPaths: (n) => `${fmtInt(n)} path disalin`,
    noCopyPaths: (why) => `Gagal menyalin path: ${why}`,
    filter: "Saring file",
    actions: "Aksi file",
    newFile: "File baru", newFolder: "Folder baru", upload: "Upload", refresh: "Segarkan", collapseAll: "Ciutkan semua",
    dismiss: "Tutup",
    loadingFiles: "Memuat file…",
    tree: "File proyek",
    loading: "Memuat…",
    emptyFolder: "Folder kosong",
    more: "Tampilkan lagi",
    retry: "Coba lagi",
    outside: "Item ini mengarah ke luar proyek, jadi tidak bisa dibuka.",
    actionsFor: (name) => `Aksi untuk ${name}`,
    menu: "Aksi",
    dropChoose: "Lepaskan, lalu pilih folder",
    dropInto: (dir) => `Lepaskan untuk meng-upload ke ${dir || "folder proyek"}`,
    uploadTo: "Upload ke",
    uploadWhat: (name, n) => `Upload ${name ??`${fmtInt(n)} file`} ke:`,
    root: "Folder utama proyek",
    cancel: "Tidak jadi",
  },
);

const FOCUS = "focus-ring-inset";
const keyOf = (r: Row) => (r.type === "item" ? r.item.path : r.key);
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
const indent = (depth: number) => ({ paddingLeft: `${8 + depth * 12}px` });
/** `dropDir` while the drop target is the owner's choice; a NUL is never in a path. */
const CHOOSE = "\u0000choose";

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

/** The Files tab: icon toolbar and filter, a lazy tree (arrows, Enter, F2, Delete, Shift+F10 menu), row kebab and right-click menu, drag-and-drop upload,
 *  VS Code-style multi-select (⌘/Ctrl/Shift-click, Space, Shift+arrows, ⌘A, Esc; long-press on touch) and dragging rows into the chat. */
export function FileTree({ root, current, onOpenFile, onMention, onMentionItems, onRenamed, onDeleted, onToast }: Props) {
  const badgeOf = useBadges(root);
  useClaudeFeed(root);
  const tree = useTreeState(root);
  const ignored = useIgnored(root, tree.dirs[""]?.items.some((i) => i.name === ".gitignore" && i.kind === "file") ?? false);
  const [infoPath, setInfoPath] = useState<string | null>(null);
  const { dirs, menu: sortEntries } = useSortedDirs(tree.dirs);
  const treeRows = useMemo(() => flatten(dirs, tree.open, ignored), [dirs, tree.open, ignored]);
  const uid = useId();
  const [focus, setFocus] = useState<string | null>(null);
  /** The folder files dragged over the panel would go into, or CHOOSE when the owner picks it on drop. */
  const [dropDir, setDropDir] = useState<string | null>(null);
  /** Files dropped outside the tree while a folder was selected, waiting for the "Upload to:" choice. */
  const [pendingDrop, setPendingDrop] = useState<{ files: File[]; dirs: string[] } | null>(null);
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState<{ item: TreeItem; x: number; y: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const dragOut = useMemo(() => makeDragOut(root), [root]);

  const uploads = useUploads(root, (d, path) => { tree.load(d); if (d) tree.expand(d, true); onToast(SAY().uploaded(path)); });

  // While filtering, every folder loaded so far is searched at once, open or not.
  const rows = useMemo(() => (query.trim() ? filterRows(flatten(dirs, new Set(Object.keys(dirs)), ignored), query) : treeRows), [query, dirs, treeRows, ignored]);
  // The server walks the whole project; what the tree already shows stays first, the rest is listed below it.
  const found = useProjectSearch(root, query);
  const farHits = useMemo(() => {
    const local = rows.flatMap((r): SearchHit[] => (r.type === "item" && r.item.kind !== "blocked" ? [{ path: r.item.path, kind: r.item.kind }] : []));
    const onScreen = new Set(local.map((h) => h.path));
    return mergeHits(local, found.hits, query).filter((h) => !onScreen.has(h.path));
  }, [rows, found.hits, query]);
  /** Opens every folder above a result (each loads when opened), then the result itself: a folder expands, a file opens in the editor. */
  const reveal = (hit: SearchHit) => {
    for (const d of parentsOf(hit.path)) tree.expand(d, true);
    if (hit.kind === "dir") tree.expand(hit.path, true);
    else onOpenFile(hit.path);
    setQuery("");
    setFocus(hit.path);
  };
  const active = rows.find((r) => keyOf(r) === focus) ?? rows[0];
  const activeItem = active?.type === "item" ? active.item : undefined;
  const sel = useTreeSelection(rows);
  // A rename moves paths the selection holds: start over. A delete only drops what it removed.
  const ops = useTreeOps({ root, refresh: (d) => tree.load(d), expand: tree.expand, onOpenFile, onRenamed: (from, to) => { sel.clear(); onRenamed(from, to); }, onDeleted: (p) => { sel.prune(p); onDeleted(p); } });
  const downloads = useDownloading(root, ops.say);
  /** Folder that new things go into: the focused folder, the focused file's folder, else the project root. */
  const targetDir = targetDirOf(activeItem);
  const { local } = useDashboardPlace();
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const create = useInlineCreate({ root, refresh: (d) => tree.load(d), expand: tree.expand, onOpenFile, say: ops.say });
  const clip = useTreeClip({ root, refresh: (d) => tree.load(d), expand: tree.expand, say: ops.say, toast: onToast });
  const copyText = (text: string, done: string) => navigator.clipboard.writeText(text).then(() => onToast(done), (e: unknown) => ops.say(SAY().noCopy(whyFailed(e))));
  const reportFailure = (reason: string | null) => { if (reason) ops.say(reason); };
  const focusRow = (key: string) => requestAnimationFrame(() => document.getElementById(`${uid}-${key}`)?.focus());
  /** A closed menu gives focus back to its row, unless its action put focus in a name input or dialog (moving it would cancel New File). */
  const refocusRow = (key: string) => requestAnimationFrame(() => { if (shouldRefocusRow(document.activeElement)) document.getElementById(`${uid}-${key}`)?.focus(); });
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
    if ((e.metaKey || e.ctrlKey) && (e.code === "KeyC" || e.code === "KeyV") && (!item || item.item.kind !== "blocked")) {
      // Copy Path (⌘⌥C) and Copy Relative Path (⌘⌥⇧C) use e.code: with Option held a Mac's e.key is "ç".
      const copyKey = e.code === "KeyC";
      if (copyKey && e.altKey && item) { e.preventDefault(); void (e.shiftKey ? copyText(relativePathOf(item.item), SAY().copiedRelative) : copyText(absolutePathOf(root, item.item.path), SAY().copiedPath)); return; }
      if (copyKey && !e.altKey && !e.shiftKey && item) { e.preventDefault(); clip.copy(copyTargets(item.item, sel.selected)); return; }
      if (!copyKey && !e.altKey && !e.shiftKey) { e.preventDefault(); void clip.paste(targetDir); return; }
    }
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

  const menuItems = (item: TreeItem) => menuItemsFor({
    item, root, local, mac, copyText, expanded: tree.open.has(item.path), canPaste: clip.clip.length > 0,
    open: () => onOpenFile(item.path), toggle: () => tree.expand(item.path, !tree.open.has(item.path)),
    openInBrowser: () => void openInBrowser(root, item).then(reportFailure),
    create: create.start, copy: () => clip.copy(copyTargets(item, sel.selected)), paste: (d) => void clip.paste(d), duplicate: () => void clip.duplicate(item),
    hostOpen: (action) => void hostOpenItem(root, item, action).then(reportFailure),
    mention: () => onMention(item.kind === "dir" ? `${item.path}/` : item.path),
    download: () => downloads.start(item.path), info: () => setInfoPath(item.path),
    rename: () => ops.ask({ kind: "rename", item }), remove: () => ops.ask({ kind: "delete", items: [item] }),
  });

  // Files dropped here go into the folder under the pointer (dropPlan). The chat composer also listens on the window for files, so these stop at the tree.
  const planOf = (e: DragEvent) => dropPlan((e.target as HTMLElement).closest<HTMLElement>("[data-dir]")?.dataset.dir, targetDir);
  const drag = (e: DragEvent) => { if (!hasFiles(e)) return; e.stopPropagation(); e.preventDefault(); const p = planOf(e); setDropDir("dir" in p ? p.dir : CHOOSE); };
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.stopPropagation();
    e.preventDefault();
    setDropDir(null);
    const files = [...e.dataTransfer.files];
    if (files.length === 0) return;
    const p = planOf(e);
    if ("dir" in p) void uploads.add(files, p.dir);
    else setPendingDrop({ files, dirs: p.choose });
  };
  const uploadTo = (dir: string) => { if (pendingDrop) void uploads.add(pendingDrop.files, dir); setPendingDrop(null); };

  /** The name input of a new file or folder, at the top of folder `dir`'s children. */
  const newRow = (dir: string, depth: number) => (create.at?.dir === dir ? <NewItemRow key={`new:${create.at.kind}`} kind={create.at.kind} depth={depth} onSubmit={create.submit} onCancel={() => { create.cancel(); focusRow(dir); }} /> : null);
  const { selected } = sel;
  const copyPaths = () => navigator.clipboard.writeText(selected.map((i) => i.path).join("\n")).then(() => onToast(SAY().copiedPaths(selected.length)), (e: unknown) => ops.say(SAY().noCopyPaths(whyFailed(e))));
  const loadingRoot = !tree.dirs[""] || (tree.dirs[""].loading && tree.dirs[""].items.length === 0);
  const t = SAY();
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onDragEnter={drag} onDragOver={drag} onDragLeave={(e) => { if (hasFiles(e)) { e.stopPropagation(); if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropDir(null); } }} onDrop={drop}>
      <div className="flex h-10 flex-none items-center gap-1 border-b px-2 max-sm:h-14">
        <label className="relative flex min-w-0 flex-1 items-center">
          <span className="sr-only">{t.filter}</span>
          <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); setQuery(""); } }} placeholder={t.filter}autoComplete="off" spellCheck={false}
            className="h-7 w-full min-w-0 rounded-md border border-transparent bg-muted/60 pr-2 pl-7 text-[13px] outline-hidden placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background max-sm:h-11 max-sm:text-base [&::-webkit-search-cancel-button]:hidden" />
        </label>
        <div role="toolbar" aria-label={t.actions} className="flex flex-none items-center">
          <IconButton label={t.newFile}onClick={() => ops.ask({ kind: "file", dir: targetDir })}><FilePlus aria-hidden /></IconButton>
          <IconButton label={t.newFolder}onClick={() => ops.ask({ kind: "folder", dir: targetDir })}><FolderPlus aria-hidden /></IconButton>
          <IconButton label={t.upload} onClick={() => picker.current?.click()}><Upload aria-hidden /></IconButton>
          <IconButton label={t.refresh}onClick={tree.refresh}><RefreshCw aria-hidden /></IconButton>
          <SortButton items={sortEntries} />
          <IconButton label={t.collapseAll}onClick={tree.collapseAll}><ListCollapse aria-hidden /></IconButton>
        </div>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { void uploads.add([...(e.target.files ?? [])], targetDir); e.target.value = ""; }} />
      </div>
      {(sel.selectMode || selected.length > 1) && (
        <SelectionBar count={selected.length} onClear={sel.clear} onCopy={() => void copyPaths()} onDelete={() => ops.ask({ kind: "delete", items: selected })}
          onMention={() => { onMentionItems(sel.mentions()); sel.clear(); }} />
      )}
      {ops.note && <p role="status" className="flex items-start gap-2 border-b bg-tone-info-bg px-3 py-2 text-xs text-tone-info-fg"><span className="flex-1">{ops.note}</span><button type="button" aria-label={t.dismiss}onClick={ops.dismissNote} className={`inline-flex size-6 items-center justify-center rounded ${FOCUS} max-sm:size-11`}><X aria-hidden className="size-3.5" /></button></p>}
      <UploadList items={uploads.items} onDismiss={uploads.dismiss} />
      {loadingRoot ? <Skeleton label={t.loadingFiles} rows={8} /> : (
        <div role="tree" aria-label={t.tree}aria-multiselectable onKeyDown={onKey} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto py-1" data-dir="">
          {newRow("", 0)}
          {rows.map((r) => {
            const key = keyOf(r);
            const selected = key === (active ? keyOf(active) : undefined);
            const base = `group/row relative flex w-full min-w-0 cursor-pointer items-center gap-1.5 pr-2 text-left text-[13px] select-none h-7 max-lg:h-11 ${FOCUS}`;
            if (r.type === "status") {
              return (
                <div key={key} id={`${uid}-${key}`} role="treeitem" aria-level={r.depth + 1} aria-selected={false} data-dir={r.dir} tabIndex={selected ? 0 : -1} onFocus={() => setFocus(key)} onClick={() => { setFocus(key); activate(r); }} style={indent(r.depth + 1)} className={`${base} text-muted-foreground hover:bg-accent/60`}>
                  {r.kind === "loading" && <span className="h-3 w-24 rounded bg-muted motion-safe:animate-pulse" aria-label={t.loading} />}
                  {r.kind === "empty" && <span className="italic">{t.emptyFolder}</span>}
                  {r.kind === "more" && <span className="text-foreground underline underline-offset-2">{t.more}</span>}
                  {r.kind === "error" && <><TriangleAlert aria-hidden className="size-4 shrink-0 text-tone-danger-fg" /><span className="min-w-0 flex-1 truncate text-tone-danger-fg">{r.text}</span><span className="underline">{t.retry}</span></>}
                </div>
              );
            }
            const { item } = r;
            const isCurrent = current === item.path;
            const usable = item.kind !== "blocked";
            const picked = sel.sel.keys.has(key);
            const row = (
              <div
                id={`${uid}-${key}`} role="treeitem" aria-level={r.depth + 1}
                aria-expanded={item.kind === "dir" ? r.expanded : undefined} aria-selected={picked} aria-current={isCurrent || undefined} aria-disabled={!usable || undefined} aria-busy={downloads.busy.has(item.path) || undefined}
                data-dir={item.kind === "dir" ? item.path : r.parent} tabIndex={selected ? 0 : -1}
                title={usable ? item.path : t.outside}
                onFocus={() => setFocus(key)}
                {...rowProps(item, () => activate(r), (e: MouseEvent) => openMenu(item, e.clientX, e.clientY))}
                style={indent(r.depth)}
                className={`${base} ${picked ? "bg-primary/15 text-foreground" : isCurrent ? "bg-accent font-medium text-foreground" : "hover:bg-accent/60"} ${isCurrent ? "font-medium" : ""} ${item.kind === "dir" && dropDir === item.path ? "bg-primary/10 ring-1 ring-primary ring-inset" : ""} ${r.ignored || !usable ? "text-muted-foreground" : ""}`}
              >
                {item.kind === "dir" ? <ChevronRight aria-hidden className={`size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${r.expanded ? "rotate-90" : ""}`} /> : <span aria-hidden className="size-3.5 shrink-0" />}
                <FileIcon name={item.name} kind={item.kind} open={r.expanded} muted={r.ignored} />
                <Truncate className="min-w-0 flex-1">{item.name}</Truncate>
                {item.kind === "file" && <BadgeChip badge={badgeOf(item.path)} />}
                {item.kind === "file" && <SizeCell size={item.size} />}
                {downloads.busy.has(item.path) && <DownloadingCell estimate={downloads.estimate.get(item.path)} />}
                {usable && (
                  <button type="button" tabIndex={-1} aria-label={t.actionsFor(item.name)} aria-haspopup="menu"
                    onClick={(e) => { e.stopPropagation(); const b = e.currentTarget.getBoundingClientRect(); openMenu(item, b.right - 208, b.bottom + 2); }}
                    className={`inline-flex size-6 flex-none items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground max-lg:size-9 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 ${menu?.item.path === item.path ? "[@media(hover:hover)]:opacity-100" : ""}`}>
                    <Ellipsis aria-hidden className="size-4" />
                  </button>
                )}
              </div>
            );
            return <Fragment key={key}>{row}{item.kind === "dir" && r.expanded && newRow(item.path, r.depth + 1)}</Fragment>;
          })}
          {query.trim() && <SearchResults query={query} hits={farHits} shown={rows.length > 0} busy={found.busy} capped={found.capped} error={found.error} onPick={reveal} />}
        </div>
      )}
      <ContextMenu at={menu} label={menu ? t.actionsFor(menu.item.name) : t.menu} items={menu ? menuItems(menu.item) : []} onClose={() => { const p = menu?.item.path; setMenu(null); if (p) refocusRow(p); }} />
      <InfoPanel root={root} path={infoPath} onClose={() => setInfoPath(null)} onToast={onToast} />
      {dropDir !== null && (
        <div role="presentation" className="pointer-events-none absolute inset-x-0 bottom-0 top-10 flex items-end justify-center p-4">
          <p className="rounded-lg border border-dashed border-primary bg-card px-4 py-2 text-[13px] font-medium shadow-md">{dropDir === CHOOSE ? t.dropChoose : t.dropInto(dropDir)}</p>
        </div>
      )}
      {pendingDrop && (
        <div role="group" aria-label={t.uploadTo}className="flex flex-wrap items-center gap-1.5 border-t bg-card px-3 py-2 text-xs">
          <span className="font-medium">{t.uploadWhat(pendingDrop.files.length === 1 ? pendingDrop.files[0]!.name : null, pendingDrop.files.length)}</span>
          {pendingDrop.dirs.map((d) => (
            <button key={d || "/"} type="button" onClick={() => uploadTo(d)} className={`rounded border px-2 py-1 hover:bg-accent ${FOCUS} max-sm:min-h-11`}>{d || t.root}</button>
          ))}
          <button type="button" onClick={() => setPendingDrop(null)} className={`rounded px-2 py-1 text-muted-foreground underline ${FOCUS} max-sm:min-h-11`}>{t.cancel}</button>
        </div>
      )}
      {ops.dialogs}
      {sel.preview}
    </div>
  );
}
