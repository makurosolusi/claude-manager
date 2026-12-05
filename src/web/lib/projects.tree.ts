import type { ProjectRow } from "../../server/dashboard.types.ts";
import { BUCKETS, tokensOf } from "./projects.table.ts";

/** Usage summed over a subtree; `count` = projects in it. */
export type Agg = Pick<ProjectRow, "sessions" | "requests" | "input" | "output" | "cache_read" | "cache_write" | "cost_usd" | "unpriced" | "last_ts"> & { count: number };
export type BucketKey = keyof typeof BUCKETS;

/** One tree node: a folder, a project (which may also have projects below it) or a named bucket. */
export interface TreeNode {
  /** Absolute path; `bucket:<kind>` for a bucket. */
  id: string;
  /** Absolute path, null for a bucket. */
  path: string | null;
  /** Compacted segment(s) relative to the parent; top-level nodes show their `~`-relative path. */
  label: string;
  /** `~`-relative full path (a bucket: its label). */
  display: string;
  row: ProjectRow | null;
  children: TreeNode[];
  agg: Agg;
  /** Project paths in this subtree, for selection. */
  paths: string[];
  bucket?: BucketKey;
}

/** A visible row of the flattened tree. */
export interface FlatRow { node: TreeNode; level: number; parent: string | null; open: boolean }

export interface TreeSort { key: string; dir: "asc" | "desc" }

/** Home dir derived from any row shown as `~…` (`project` minus the display tail); null when no row is under home. */
export function homeOf(rows: readonly Pick<ProjectRow, "project" | "path_display">[]): string | null {
  const r = rows.find((x) => x.path_display.startsWith("~"));
  return r ? r.project.slice(0, r.project.length - (r.path_display.length - 1)) : null;
}

/** Absolute path in display form: `~` for home and below, unchanged elsewhere. */
export const displayOf = (path: string, home: string | null): string =>
  home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;

const emptyAgg = (): Agg => ({ sessions: 0, requests: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, cost_usd: 0, unpriced: 0, last_ts: null, count: 0 });
function addAgg(a: Agg, b: Agg | ProjectRow, count: number): void {
  a.sessions += b.sessions; a.requests += b.requests; a.input += b.input; a.output += b.output;
  a.cache_read += b.cache_read; a.cache_write += b.cache_write; a.cost_usd += b.cost_usd; a.unpriced += b.unpriced; a.count += count;
  if (b.last_ts && (!a.last_ts || b.last_ts > a.last_ts)) a.last_ts = b.last_ts;
}

interface Raw { path: string; row: ProjectRow | null; kids: Map<string, Raw> }

function toNode(raw: Raw, home: string | null, parent: string | null): TreeNode {
  let n = raw;
  while (!n.row && n.kids.size === 1) n = n.kids.values().next().value!; // VS Code style: a folder with one child merges into it
  const children = [...n.kids.values()].map((k) => toNode(k, home, n.path));
  const agg = emptyAgg();
  if (n.row) addAgg(agg, n.row, 1);
  for (const c of children) addAgg(agg, c.agg, c.agg.count);
  const display = displayOf(n.path, home);
  return {
    id: n.path, path: n.path, display, row: n.row, children, agg,
    label: parent === null ? display : n.path.slice(parent.length + 1),
    paths: [...(n.row ? [n.row.project] : []), ...children.flatMap((c) => c.paths)],
  };
}

/** Nodes of a path trie built from `rows`; top-level nodes carry their display path. */
function trie(rows: readonly ProjectRow[], home: string | null): TreeNode[] {
  const root: Raw = { path: "", row: null, kids: new Map() };
  for (const r of rows) {
    let n = root;
    for (const seg of r.project.split("/").filter(Boolean)) {
      // Privacy mode sends `~/…` (and `[path 1a2b3c4d]`), which start without a slash.
      const path = n === root && !r.project.startsWith("/") ? seg : `${n.path}/${seg}`;
      let k = n.kids.get(seg);
      if (!k) n.kids.set(seg, (k = { path, row: null, kids: new Map() }));
      n = k;
    }
    n.row = r;
  }
  return [...root.kids.values()].map((k) => toNode(k, home, null));
}

const SORT_KEY: Record<string, (a: Agg) => number | string> = {
  cost: (a) => a.cost_usd, sessions: (a) => a.sessions, requests: (a) => a.requests, tokens: tokensOf, last: (a) => a.last_ts ?? "",
  name: () => "", // every node ties, so the label tie-break orders them A-Z
};

/** Sorts siblings at every level by the sort column (default cost), ties by label. */
export function sortTree(nodes: TreeNode[], s: TreeSort): TreeNode[] {
  const key = SORT_KEY[s.key] ?? SORT_KEY.cost!;
  const sign = s.dir === "asc" ? 1 : -1;
  const cmp = (a: TreeNode, b: TreeNode) => {
    const x = key(a.agg), y = key(b.agg);
    const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
    return sign * d || a.label.localeCompare(b.label);
  };
  return [...nodes].sort(cmp).map((n) => ({ ...n, children: sortTree(n.children, s) }));
}

/** The project tree: folders sorted by `sort`, then the non-empty buckets (Outside home, Temporary, Home) in their fixed order. `temp` false drops temp dirs. */
export function buildTree(rows: readonly ProjectRow[], sort: TreeSort, temp: boolean): TreeNode[] {
  const home = homeOf(rows);
  const inBucket = (r: ProjectRow) => r.kind in BUCKETS;
  const main = sortTree(trie(rows.filter((r) => !inBucket(r)), home), sort);
  const buckets = (Object.keys(BUCKETS) as BucketKey[])
    .filter((k) => k !== "temp" || temp)
    .sort((a, b) => BUCKETS[a].rank - BUCKETS[b].rank)
    .map((k): TreeNode | null => {
      const rs = rows.filter((r) => r.kind === k);
      if (!rs.length) return null;
      // Home holds only `~` and `/`: listed flat, never nested into each other.
      const kids = k === "home" ? rs.map((r) => toNode({ path: r.project, row: r, kids: new Map() }, home, null)) : trie(rs, home);
      const agg = emptyAgg();
      for (const c of kids) addAgg(agg, c.agg, c.agg.count);
      return { id: `bucket:${k}`, path: null, label: BUCKETS[k].label, display: BUCKETS[k].label, row: null, children: sortTree(kids, sort), agg, paths: kids.flatMap((c) => c.paths), bucket: k };
    });
  return [...main, ...buckets.filter((b): b is TreeNode => b !== null)];
}

/** Expansion: a base (default = top level open, projects open to DEFAULT_OPEN_LEVELS, plain folders and buckets closed; or all / none) plus the ids the user flipped from it. */
export interface Expansion { base: "default" | "all" | "none"; flips: string[] }
export const DEFAULT_EXPANSION: Expansion = { base: "default", flips: [] };
/** Levels open by default (0 and 1, so level-2 rows show). */
export const DEFAULT_OPEN_LEVELS = 2;

/** Whether `node` at `level` is open under `e`. */
export function isOpen(e: Expansion, node: TreeNode, level: number): boolean {
  // Plain folders below the top start closed so they read as folders, not as rows that dominate the list.
  const base = e.base === "all" ? true : e.base === "none" ? false : !node.bucket && (level === 0 || (node.row !== null && level < DEFAULT_OPEN_LEVELS));
  return base !== e.flips.includes(node.id);
}

/** `e` with `id` flipped. */
export const toggleExpansion = (e: Expansion, id: string): Expansion =>
  ({ ...e, flips: e.flips.includes(id) ? e.flips.filter((x) => x !== id) : [...e.flips, id] });

/** Visible rows in display order; `searching` opens every node so each match shows with its ancestors. */
export function flattenTree(nodes: readonly TreeNode[], e: Expansion, searching: boolean): FlatRow[] {
  const out: FlatRow[] = [];
  const walk = (ns: readonly TreeNode[], level: number, parent: string | null) => {
    for (const node of ns) {
      const open = node.children.length > 0 && (searching || isOpen(e, node, level));
      out.push({ node, level, parent, open });
      if (open) walk(node.children, level + 1, node.id);
    }
  };
  walk(nodes, 0, null);
  return out;
}

/** Checkbox state of a node: every, some or none of its projects selected. */
export function checkState(node: Pick<TreeNode, "paths">, selected: ReadonlySet<string>): "all" | "some" | "none" {
  const n = node.paths.reduce((a, p) => a + (selected.has(p) ? 1 : 0), 0);
  return n === 0 ? "none" : n === node.paths.length ? "all" : "some";
}

/** Selection after checking (or unchecking, when fully selected) a node: its whole subtree follows. */
export function toggleSelect(selected: ReadonlySet<string>, node: Pick<TreeNode, "paths">, on = checkState(node, selected) !== "all"): Set<string> {
  const next = new Set(selected);
  for (const p of node.paths) if (on) next.add(p); else next.delete(p);
  return next;
}

/** Shift-click: every visible row between `from` and `to` (inclusive) set to `on`. */
export function selectRange(selected: ReadonlySet<string>, rows: readonly { node: Pick<TreeNode, "paths"> }[], from: number, to: number, on: boolean): Set<string> {
  let next = new Set(selected);
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) if (rows[i]) next = toggleSelect(next, rows[i]!.node, on);
  return next;
}

/** Paths to send for a hide: a fully selected folder/project sends its own path (which covers its subtree), others their selected projects. */
export function selectionPaths(nodes: readonly TreeNode[], selected: ReadonlySet<string>): { paths: string[]; folders: string[] } {
  const paths: string[] = [], folders: string[] = [];
  const walk = (ns: readonly TreeNode[]) => {
    for (const n of ns) {
      const s = checkState(n, selected);
      if (s === "none") continue;
      if (s === "all" && n.path) { paths.push(n.path); if (n.children.length) folders.push(n.display); continue; }
      if (n.row && selected.has(n.row.project)) paths.push(n.row.project);
      walk(n.children);
    }
  };
  walk(nodes);
  return { paths, folders };
}
