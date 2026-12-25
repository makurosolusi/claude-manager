import { useMemo, type ReactNode } from "react";
import type { ProjectRow } from "../../server/dashboard.types.ts";
import { visibleColumns, type Sort } from "@/components/data.table.tsx";
import { usageColumns } from "@/components/projects.columns.tsx";
import { SelectBox } from "@/components/project.select.tsx";
import type { useSelection } from "@/components/project.select.state.tsx";
import { ProjectTree } from "@/components/project.tree.tsx";
import type { TreeRowCtx } from "@/components/project.tree.row.tsx";
import { buildTree, checkState, flattenTree, type Expansion, type FlatRow, type TreeNode } from "@/lib/projects.tree.ts";
import type { Density } from "@/lib/table.prefs.ts";
import { words } from "../../lang/lang.ts";

const ROW_H = { compact: "h-9", comfortable: "h-11" } as const;
const SAY = words({ selectAll: "Select all shown projects" }, { selectAll: "Pilih semua proyek yang tampil" });

interface Props {
  /** Projects after search, facets and the temp toggle. */
  rows: ProjectRow[] | undefined;
  q: string;
  sort: Sort;
  onSort: (s: Sort) => void;
  expansion: Expansion;
  onToggle: (id: string) => void;
  selection: ReturnType<typeof useSelection>;
  selectable: boolean;
  hiddenMode: boolean;
  viaOf: (r: ProjectRow) => string | null;
  onAction: (n: TreeNode) => void;
  hrefOf: (r: ProjectRow) => string;
  now: number;
  totalCost: number;
  hiddenCols: readonly string[];
  density: Density;
  stale?: boolean;
  error?: Error;
  onRetry: () => void;
  empty: ReactNode;
}

/** Tree layout of the Projects page: builds and flattens the tree (memoized) and wires rows to selection and actions. */
export function ProjectTreeView(p: Props) {
  const { selection } = p;
  const tree = useMemo(() => (p.rows ? buildTree(p.rows, p.sort, true) : undefined), [p.rows, p.sort.key, p.sort.dir]);
  const flat = useMemo(() => (tree ? flattenTree(tree, p.expansion, p.q !== "") : undefined), [tree, p.expansion, p.q]);
  const columns = useMemo(() => visibleColumns(usageColumns<FlatRow>((r) => r.node.agg, p.totalCost, p.now), p.hiddenCols), [p.totalCost, p.now, p.hiddenCols]);
  const ctx = useMemo<TreeRowCtx>(() => ({
    columns, q: p.q, rowH: ROW_H[p.density], selectable: p.selectable, hiddenMode: p.hiddenMode, selected: selection.selected,
    hrefOf: (n) => (n.row ? p.hrefOf(n.row) : undefined),
    viaOf: (n) => (n.row && p.hiddenMode ? p.viaOf(n.row) : null),
    onToggle: p.onToggle,
    onPick: (i, shift) => flat && selection.pick(flat, i, shift),
    onAction: p.onAction,
  }), [columns, p.q, p.density, p.selectable, p.hiddenMode, selection.selected, flat, p.onToggle, p.onAction, p.viaOf]);
  const all = useMemo(() => tree?.flatMap((n) => n.paths) ?? [], [tree]);
  const selectAll = (
    <SelectBox state={checkState({ paths: all }, selection.selected)} label={SAY().selectAll} onPick={() => selection.toggleAll(all)} />
  );
  return <ProjectTree rows={flat} ctx={ctx} selectAll={selectAll} sort={p.sort} onSort={p.onSort} stale={p.stale} error={p.error} onRetry={p.onRetry} empty={p.empty} />;
}
