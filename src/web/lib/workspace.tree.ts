import { useCallback, useRef, useState } from "react";
import { useKeyEffect } from "./key.effect.use.ts";
import { listDir, whyFailed, type TreeItem } from "./workspace.files.ts";

/** One loaded folder: its entries so far, the cursor for more, and whether a load is running or failed. */
export interface DirState { items: TreeItem[]; next: string | null; loading: boolean; error: string | null }
export type Row =
  | { type: "item"; item: TreeItem; depth: number; parent: string; expanded: boolean; ignored: boolean }
  | { type: "status"; key: string; dir: string; depth: number; kind: "loading" | "error" | "empty" | "more"; text?: string };

/** Build output, dependencies and caches: shown muted and last. `.gitignore` names are added to these when the project has one. */
export const DEFAULT_IGNORED: ReadonlySet<string> = new Set(["node_modules", "dist", "build", ".next", "coverage", ".git"]);

/** Plain names from a `.gitignore` (`dist/`, `/out`, `.cache`). ponytail: globs, negations and nested paths are skipped, not matched. */
export function parseIgnore(text: string): string[] {
  return text.split("\n").map((l) => l.trim().replace(/^\//, "").replace(/\/$/, "")).filter((l) => l && !l.startsWith("#") && !l.startsWith("!") && !/[*?[\]/\\]/.test(l));
}

/** The visible rows, depth first: an expanded folder is followed by its children and, when needed, a status row. Ignored names go last. */
export function flatten(dirs: Readonly<Record<string, DirState>>, open: ReadonlySet<string>, ignored: ReadonlySet<string> = DEFAULT_IGNORED, dir = "", depth = 0): Row[] {
  const d = dirs[dir];
  if (!d) return [{ type: "status", key: `${dir}:loading`, dir, depth, kind: "loading" }];
  const rows: Row[] = [];
  const items = [...d.items.filter((i) => !ignored.has(i.name)), ...d.items.filter((i) => ignored.has(i.name))];
  for (const item of items) {
    const expanded = item.kind === "dir" && open.has(item.path);
    rows.push({ type: "item", item, depth, parent: dir, expanded, ignored: ignored.has(item.name) });
    if (expanded) rows.push(...flatten(dirs, open, ignored, item.path, depth + 1));
  }
  if (d.error) rows.push({ type: "status", key: `${dir}:error`, dir, depth, kind: "error", text: d.error });
  else if (d.loading) rows.push({ type: "status", key: `${dir}:loading`, dir, depth, kind: "loading" });
  else if (d.next) rows.push({ type: "status", key: `${dir}:more`, dir, depth, kind: "more" });
  else if (d.items.length === 0) rows.push({ type: "status", key: `${dir}:empty`, dir, depth, kind: "empty" });
  return rows;
}

/** Rows whose name contains `query` (any case), with the folders above them; status rows drop out. Searches loaded folders only. */
export function filterRows(rows: readonly Row[], query: string): Row[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  const keep = new Set<Row>();
  const above: Row[] = [];
  for (const r of rows) {
    if (r.type !== "item") continue;
    above.length = r.depth;
    if (r.item.name.toLowerCase().includes(q)) { for (const a of above) keep.add(a); keep.add(r); }
    above.push(r);
  }
  return rows.filter((r) => keep.has(r));
}

/** Lazy folder state of one project: a folder is fetched when first opened, and more is fetched page by page. */
export function useTreeState(root: string, ignored: ReadonlySet<string> = DEFAULT_IGNORED) {
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef({ root, dirs });
  latest.current = { root, dirs };
  const inflight = useRef(new Set<string>());

  /** Fetches a folder's first page (or, with `more`, the next one); a repeat call while one is running does nothing. */
  const load = useCallback((dir: string, more = false) => {
    if (inflight.current.has(dir)) return;
    const cur = latest.current.dirs[dir];
    const cursor = more ? (cur?.next ?? undefined) : undefined;
    inflight.current.add(dir);
    setDirs((a) => ({ ...a, [dir]: { items: a[dir]?.items ?? [], next: a[dir]?.next ?? null, loading: true, error: null } }));
    const done = (next: (a: Record<string, DirState>) => DirState) => {
      inflight.current.delete(dir);
      if (latest.current.root === root) setDirs((a) => ({ ...a, [dir]: next(a) }));
    };
    listDir(root, dir, cursor).then(
      (p) => done((a) => ({ items: more ? [...(a[dir]?.items ?? []), ...p.items] : p.items, next: p.next, loading: false, error: null })),
      (e: unknown) => done((a) => ({ items: a[dir]?.items ?? [], next: a[dir]?.next ?? null, loading: false, error: whyFailed(e) })),
    );
  }, [root]);

  useKeyEffect(() => {
    inflight.current.clear();
    setDirs({});
    setOpen(new Set());
    load("");
  }, [root, load]);

  const expand = useCallback((dir: string, on: boolean) => {
    setOpen((s) => { const n = new Set(s); if (on) n.add(dir); else n.delete(dir); return n; });
    if (on && !latest.current.dirs[dir]) load(dir);
  }, [load]);

  /** Re-reads the project root and every open folder. */
  const refresh = useCallback(() => { load(""); for (const d of open) load(d); }, [load, open]);
  return { dirs, open, load, expand, refresh, collapseAll: () => setOpen(new Set()), rows: flatten(dirs, open, ignored) };
}
