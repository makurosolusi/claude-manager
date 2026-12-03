import { useId, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { AtSign, ChevronDown, ChevronRight, File, FilePlus, Folder, FolderOpen, FolderPlus, Image as ImageIcon, Lock, Pencil, TriangleAlert, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { useTreeOps, useUploads } from "@/components/workspace.tree.ops.tsx";
import { IMAGE_EXT, parentOf } from "@/lib/workspace.files.ts";
import { useTreeState, type Row } from "@/lib/workspace.tree.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:-outline-offset-2";
const keyOf = (r: Row) => (r.type === "item" ? r.item.path : r.key);
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");

interface Props {
  root: string;
  /** The file open in the editor (highlighted). */
  current: string | null;
  onOpenFile: (path: string) => void;
  onMention: (path: string) => void;
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
}

function RowIcon({ row }: { row: Extract<Row, { type: "item" }> }) {
  const cls = "size-4 shrink-0 text-muted-foreground";
  if (row.item.kind === "dir") return row.expanded ? <FolderOpen aria-hidden className={cls} /> : <Folder aria-hidden className={cls} />;
  if (row.item.kind === "blocked") return <Lock aria-hidden className={cls} />;
  return IMAGE_EXT.test(row.item.name) ? <ImageIcon aria-hidden className={cls} /> : <File aria-hidden className={cls} />;
}

/** The Files tab: a lazy tree (arrow keys, Enter, F2 rename, Delete), new file / folder, drag-and-drop upload and `@` mentions. */
export function FileTree({ root, current, onOpenFile, onMention, onRenamed, onDeleted }: Props) {
  const tree = useTreeState(root);
  const uid = useId();
  const [focus, setFocus] = useState<string | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const ops = useTreeOps({ root, refresh: (d) => tree.load(d), expand: tree.expand, onOpenFile, onRenamed, onDeleted });
  const uploads = useUploads(root, (d) => tree.load(d));

  const rows = tree.rows;
  const active = rows.find((r) => keyOf(r) === focus) ?? rows[0];
  const activeItem = active?.type === "item" ? active.item : undefined;
  /** Folder that new things go into: the focused folder, the focused file's folder, else the project root. */
  const targetDir = activeItem ? (activeItem.kind === "dir" ? activeItem.path : parentOf(activeItem.path)) : "";
  const move = (r: Row | undefined) => {
    if (!r) return;
    setFocus(keyOf(r));
    requestAnimationFrame(() => document.getElementById(`${uid}-${keyOf(r)}`)?.focus());
  };
  const activate = (r: Row) => {
    if (r.type === "status") { if (r.kind === "more") tree.load(r.dir, true); else if (r.kind === "error") tree.load(r.dir); return; }
    if (r.item.kind === "dir") tree.expand(r.item.path, !r.expanded);
    else if (r.item.kind === "file") onOpenFile(r.item.path);
  };

  const onKey = (e: KeyboardEvent) => {
    if (!active || e.altKey || e.ctrlKey || (e.metaKey && e.key !== "Backspace")) return;
    const i = rows.indexOf(active);
    const item = active.type === "item" ? active : undefined;
    const handled = (fn: () => void) => { e.preventDefault(); fn(); };
    switch (e.key) {
      case "ArrowDown": return handled(() => move(rows[Math.min(i + 1, rows.length - 1)]));
      case "ArrowUp": return handled(() => move(rows[Math.max(i - 1, 0)]));
      case "Home": return handled(() => move(rows[0]));
      case "End": return handled(() => move(rows.at(-1)));
      case "ArrowRight": if (item?.item.kind === "dir") return handled(() => (item.expanded ? move(rows[i + 1]) : tree.expand(item.item.path, true))); return;
      case "ArrowLeft": return handled(() => {
        if (item?.item.kind === "dir" && item.expanded) tree.expand(item.item.path, false);
        else move(rows.find((r) => r.type === "item" && r.item.path === (item ? item.parent : (active as Extract<Row, { type: "status" }>).dir)));
      });
      case "Enter": case " ": return handled(() => activate(active));
      case "F2": if (item && item.item.kind !== "blocked") return handled(() => ops.ask({ kind: "rename", item: item.item })); return;
      case "Delete": case "Backspace": if (item && item.item.kind !== "blocked") return handled(() => ops.ask({ kind: "delete", item: item.item })); return;
    }
  };

  // Files dropped here go into the folder under the pointer. The chat composer also listens on the window for files, so these stop at the tree.
  const dropTarget = (e: DragEvent) => (e.target as HTMLElement).closest<HTMLElement>("[data-dir]")?.dataset.dir ?? targetDir;
  const drag = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.stopPropagation();
    e.preventDefault();
    setDropDir(dropTarget(e));
  };
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.stopPropagation();
    e.preventDefault();
    setDropDir(null);
    void uploads.add([...e.dataTransfer.files], dropTarget(e));
  };

  const btn = "max-sm:min-h-11";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" onDragEnter={drag} onDragOver={drag} onDragLeave={(e) => { if (hasFiles(e)) { e.stopPropagation(); if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropDir(null); } }} onDrop={drop}>
      <div className="flex flex-wrap gap-1.5 border-b px-3 py-2" role="toolbar" aria-label="File actions">
        <Button size="sm" variant="outline" className={btn} onClick={() => ops.ask({ kind: "file", dir: targetDir })}><FilePlus aria-hidden />New file</Button>
        <Button size="sm" variant="outline" className={btn} onClick={() => ops.ask({ kind: "folder", dir: targetDir })}><FolderPlus aria-hidden />New folder</Button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { void uploads.add([...(e.target.files ?? [])], targetDir); e.target.value = ""; }} />
        <Button size="sm" variant="outline" className={btn} onClick={() => picker.current?.click()}><Upload aria-hidden />Upload</Button>
        {activeItem && activeItem.kind !== "blocked" && (
          <>
            <Button size="sm" variant="ghost" className={btn} aria-label={`Mention ${activeItem.name} in chat`} onClick={() => onMention(activeItem.kind === "dir" ? `${activeItem.path}/` : activeItem.path)}><AtSign aria-hidden />Mention</Button>
            <Button size="sm" variant="ghost" className={btn} aria-label={`Rename ${activeItem.name}`} onClick={() => ops.ask({ kind: "rename", item: activeItem })}><Pencil aria-hidden />Rename</Button>
            <Button size="sm" variant="ghost" className={btn} aria-label={`Delete ${activeItem.name}`} onClick={() => ops.ask({ kind: "delete", item: activeItem })}><Trash2 aria-hidden />Delete</Button>
          </>
        )}
      </div>
      {ops.note && <p role="status" className="flex items-start gap-2 border-b bg-tone-info-bg px-3 py-2 text-xs text-tone-info-fg"><span className="flex-1">{ops.note}</span><button type="button" aria-label="Dismiss" onClick={ops.dismissNote} className={`inline-flex size-6 items-center justify-center rounded ${FOCUS} max-sm:size-11`}><X aria-hidden className="size-3.5" /></button></p>}
      {uploads.items.length > 0 && (
        <ul aria-label="Uploads" className="flex flex-col gap-1.5 border-b px-3 py-2">
          {uploads.items.map((u) => (
            <li key={u.key} className="flex flex-col gap-1 text-xs">
              <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{u.name}</span>{u.error ? <button type="button" onClick={() => uploads.dismiss(u.key)} className={`underline ${FOCUS}`}>Dismiss</button> : <span className="text-muted-foreground">{u.progress}%</span>}</div>
              {u.error ? <span role="alert" className="text-tone-danger-fg">{u.error}</span> : <div role="progressbar" aria-label={`Uploading ${u.name}`} aria-valuenow={u.progress} aria-valuemin={0} aria-valuemax={100} className="h-1 overflow-hidden rounded bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${u.progress}%` }} /></div>}
            </li>
          ))}
        </ul>
      )}
      <div role="tree" aria-label="Project files" onKeyDown={onKey} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto py-1" data-dir="">
        {rows.map((r) => {
          const key = keyOf(r);
          const selected = key === (active ? keyOf(active) : undefined);
          const pad = { paddingLeft: `${0.75 + r.depth * 1.1}rem` };
          const base = `flex w-full min-w-0 items-center gap-1.5 pr-3 text-left text-sm hover:bg-accent min-h-9 max-lg:min-h-11 ${FOCUS}`;
          if (r.type === "status") {
            return (
              <div key={key} id={`${uid}-${key}`} role="treeitem" aria-level={r.depth + 1} aria-selected={false} tabIndex={selected ? 0 : -1} onFocus={() => setFocus(key)} onClick={() => { setFocus(key); activate(r); }} style={pad} className={`${base} cursor-pointer text-muted-foreground`}>
                {r.kind === "loading" && "Loading…"}
                {r.kind === "empty" && "This folder is empty"}
                {r.kind === "more" && <span className="text-foreground underline">Show more</span>}
                {r.kind === "error" && <><TriangleAlert aria-hidden className="size-4 shrink-0 text-tone-danger-fg" /><span className="min-w-0 flex-1 truncate text-tone-danger-fg">{r.text}</span><span className="underline">Retry</span></>}
              </div>
            );
          }
          const { item } = r;
          return (
            <div
              key={key}
              id={`${uid}-${key}`}
              role="treeitem"
              aria-level={r.depth + 1}
              aria-expanded={item.kind === "dir" ? r.expanded : undefined}
              aria-selected={current === item.path}
              aria-disabled={item.kind === "blocked" || undefined}
              data-dir={item.kind === "dir" ? item.path : r.parent}
              tabIndex={selected ? 0 : -1}
              title={item.kind === "blocked" ? "This item points outside the project, so it can't be opened." : item.path}
              onFocus={() => setFocus(key)}
              onClick={() => { setFocus(key); activate(r); }}
              style={pad}
              className={`${base} cursor-pointer ${current === item.path ? "bg-accent font-medium" : ""} ${item.kind === "dir" && dropDir === item.path ? "ring-1 ring-ring ring-inset" : ""} ${item.kind === "blocked" ? "text-muted-foreground" : ""}`}
            >
              {item.kind === "dir" ? (r.expanded ? <ChevronDown aria-hidden className="size-3.5 shrink-0" /> : <ChevronRight aria-hidden className="size-3.5 shrink-0" />) : <span aria-hidden className="size-3.5 shrink-0" />}
              <RowIcon row={r} />
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
            </div>
          );
        })}
      </div>
      {dropDir !== null && (
        <div role="presentation" className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80">
          <p className="rounded-xl border-2 border-dashed border-ring bg-card px-5 py-4 text-sm font-medium">Drop to upload into {dropDir || "the project folder"}</p>
        </div>
      )}
      {ops.dialogs}
    </div>
  );
}
