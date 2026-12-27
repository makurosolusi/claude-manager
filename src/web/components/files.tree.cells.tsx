import { useMemo, useState } from "react";
import { ArrowUpDown } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { words } from "../../lang/lang.ts";
import { ContextMenu, type MenuItem } from "@/components/workspace.context.menu.tsx";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { formatSize, loadSort, pickSort, saveSort, sortItems, type Sort, type SortKey } from "@/lib/files.sort.ts";
import type { DirState } from "@/lib/workspace.tree.ts";

// Small pieces of a Files tree row and of its toolbar: the size cell, the "Downloading…" cell and the sort choice.

const SAY = words(
  { downloading: "Downloading", sort: "Sort", sortFiles: "Sort files", name: "Name", size: "Size", modified: "Date modified" },
  { downloading: "Men-download", sort: "Urutkan", sortFiles: "Urutkan file", name: "Nama", size: "Ukuran", modified: "Diubah" },
);

/** The muted, right-aligned size of a file row. */
export function SizeCell({ size }: { size: number | null }) {
  return size === null ? null : <span className="flex-none text-right text-xs text-muted-foreground tabular-nums">{formatSize(size)}</span>;
}

/** "Downloading…" with, for a folder zip, the size to expect (the browser's own download has no progress the page can read). */
export function DownloadingCell({ estimate }: { estimate?: number }) {
  return <span role="status" className="inline-flex flex-none items-center gap-1 text-xs text-muted-foreground"><ActMark act="send" className="text-current" />{SAY().downloading}{estimate === undefined ? "" : ` ~${formatSize(estimate)}`}…</span>;
}

/** The toolbar's Sort button and the menu it opens. */
export function SortButton({ items }: { items: MenuItem[] }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <IconButton label={SAY().sort} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setAt({ x: b.right - 208, y: b.bottom + 2 }); }}><ArrowUpDown aria-hidden /></IconButton>
      <ContextMenu at={at} label={SAY().sortFiles} items={items} onClose={() => setAt(null)} />
    </>
  );
}

/** The loaded folders re-sorted by the saved choice (the server pages in name order, so a later page can land out of order), and the Sort menu's entries. */
export function useSortedDirs(dirs: Readonly<Record<string, DirState>>): { dirs: Record<string, DirState>; menu: MenuItem[] } {
  const [sort, setSort] = useState<Sort>(() => loadSort());
  const sorted = useMemo(() => Object.fromEntries(Object.entries(dirs).map(([k, d]) => [k, { ...d, items: sortItems(d.items, sort) }])), [dirs, sort]);
  const choose = (key: SortKey) => setSort((cur) => { const next = pickSort(cur, key); saveSort(next); return next; });
  const entry = (key: SortKey, label: string): MenuItem => ({ id: `sort-${key}`, label, hint: sort.key === key ? (sort.dir === "asc" ? "↑" : "↓") : undefined, icon: <ArrowUpDown />, onSelect: () => choose(key) });
  const t = SAY();
  return { dirs: sorted, menu: [entry("name", t.name), entry("size", t.size), entry("modified", t.modified)] };
}
