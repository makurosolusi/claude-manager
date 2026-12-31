// How terminals are arranged (docs/plans/terminal-layout-rules-t2598.md): a tree of splits with panes as leaves. Pure: every
// function returns a new layout, or the same object when nothing changes. The screen only draws what `rects` gives.

export type Pane = { kind: "pane"; id: string; tabs: string[]; active: string | null };
export type Split = { kind: "split"; id: string; dir: "row" | "column"; ratio: number; a: Node; b: Node };
export type Node = Pane | Split;
export type Layout = { v: 1; root: Node; focus: string };
export type Edge = "left" | "right" | "up" | "down";
export type Side = "center" | Edge;
export type LayoutShell = { id: string; owner?: unknown; kind?: "log" };
export type Rect = { x: number; y: number; w: number; h: number };
export type PaneRect = Rect & { id: string };
export type DividerRect = Rect & { id: string; dir: Split["dir"] };

const MIN_PANE_W = 240;
const MIN_PANE_H = 120;
const MIN_RATIO = 0.1;
const MAX_RATIO = 0.9;
const EDGE_ZONE = 0.25;
const MAX_DEPTH = 64;
const storageKey = (root: string) => `cm-terminal-layout:${root}`;

export const emptyLayout = (): Layout => ({ v: 1, root: { kind: "pane", id: "p1", tabs: [], active: null }, focus: "p1" });

const panesOf = (node: Node): Pane[] => (node.kind === "pane" ? [node] : [...panesOf(node.a), ...panesOf(node.b)]);
/** Panes in reading order. */
export const panes = (layout: Layout): Pane[] => panesOf(layout.root);
export const paneOf = (layout: Layout, shell: string): Pane | null => panes(layout).find((p) => p.tabs.includes(shell)) ?? null;
const paneById = (layout: Layout, id: string): Pane | null => panes(layout).find((p) => p.id === id) ?? null;

/** The tree with the node `id` replaced by `fn(node)`; untouched branches keep their identity. */
function update(node: Node, id: string, fn: (n: Node) => Node): Node {
  if (node.id === id) return fn(node);
  if (node.kind === "pane") return node;
  const a = update(node.a, id, fn);
  const b = update(node.b, id, fn);
  return a === node.a && b === node.b ? node : { ...node, a, b };
}
const updatePane = (node: Node, id: string, fn: (p: Pane) => Node): Node => update(node, id, (n) => (n.kind === "pane" ? fn(n) : n));

/** Collapses every empty pane into its sibling; a lone pane stays. */
function prune(node: Node): Node {
  if (node.kind === "pane") return node;
  const a = prune(node.a);
  const b = prune(node.b);
  if (a.kind === "pane" && !a.tabs.length) return b;
  if (b.kind === "pane" && !b.tabs.length) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

/** The pane without the tabs `keep` refuses; a lost active tab passes to its right, else to its left. */
function retain(pane: Pane, keep: (shell: string) => boolean): Pane {
  if (pane.tabs.every(keep)) return pane;
  let active = pane.active;
  if (active !== null && !keep(active)) {
    const at = pane.tabs.indexOf(active);
    active = pane.tabs.slice(at + 1).find(keep) ?? pane.tabs.slice(0, at).reverse().find(keep) ?? null;
  }
  return { ...pane, tabs: pane.tabs.filter(keep), active };
}

/** The nearest pane that stays when `id` leaves: the first one in its sibling, else further up. */
function heir(node: Node, id: string, stays: (p: Pane) => boolean): Pane | null {
  if (node.kind === "pane") return null;
  for (const [own, other] of [[node.a, node.b], [node.b, node.a]] as const) {
    if (own.id !== id && !panesOf(own).some((p) => p.id === id)) continue;
    return heir(own, id, stays) ?? panesOf(other).find(stays) ?? null;
  }
  return null;
}

const unchanged = (before: Layout, after: Layout): Layout => (JSON.stringify(before) === JSON.stringify(after) ? before : after);

/** Makes the tree hold exactly the living shells. New ones never split and never take the focus or an active tab. */
export function sync(layout: Layout, shells: LayoutShell[]): Layout {
  const alive = new Map(shells.map((s) => [s.id, s]));
  const background = (id: string) => alive.get(id)?.owner != null || alive.get(id)?.kind === "log";
  let root = layout.root;
  for (const pane of panes(layout)) root = updatePane(root, pane.id, (p) => retain(p, (id) => alive.has(id)));
  const kept = panesOf(root).filter((p) => p.tabs.length);
  root = prune(root);
  let focus = layout.focus;
  if (!panesOf(root).some((p) => p.id === focus)) {
    focus = heir(layout.root, focus, (p) => kept.some((k) => k.id === p.id))?.id ?? panesOf(root)[0]!.id;
  }
  const present = new Set(panesOf(root).flatMap((p) => p.tabs));
  for (const id of alive.keys()) {
    if (present.has(id)) continue;
    const target = (background(id) ? panesOf(root).find((p) => p.tabs.some(background)) : undefined)?.id ?? focus;
    root = updatePane(root, target, (p) => ({ ...p, tabs: [...p.tabs, id] }));
  }
  for (const pane of panesOf(root)) {
    if (pane.active !== null || !pane.tabs.length) continue;
    const active = pane.tabs.find((id) => !background(id)) ?? pane.tabs[0]!;
    root = updatePane(root, pane.id, (p) => ({ ...p, active }));
  }
  return root === layout.root && focus === layout.focus ? layout : { ...layout, root, focus };
}

/** Puts `shell` in a new pane on that side of `target`, inside `root`; ids count on from the ones of `layout`. */
function wrap(layout: Layout, root: Node, target: string, side: Edge, shell: string): Layout {
  const numbers = (n: Node): number[] => [Number(/\d+$/.exec(n.id)?.[0] ?? 0), ...(n.kind === "split" ? [...numbers(n.a), ...numbers(n.b)] : [])];
  const next = Math.max(...numbers(layout.root)) + 1;
  const added: Pane = { kind: "pane", id: `p${next}`, tabs: [shell], active: shell };
  const first = side === "left" || side === "up";
  const dir = side === "left" || side === "right" ? "row" : "column";
  const split = (old: Pane): Split => ({ kind: "split", id: `s${next + 1}`, dir, ratio: 0.5, a: first ? added : old, b: first ? old : added });
  return { ...layout, root: prune(updatePane(root, target, split)), focus: added.id };
}

/** Adds `shell` to a pane at `index` (default: last) as its active tab, and focuses it. */
function insert(layout: Layout, root: Node, target: string, shell: string, index?: number): Layout {
  const next = updatePane(root, target, (p) => {
    const tabs = [...p.tabs];
    tabs.splice(Math.max(0, Math.min(index ?? tabs.length, tabs.length)), 0, shell);
    return { ...p, tabs, active: shell };
  });
  return { ...layout, root: prune(next), focus: target };
}

/** Moves a shell; `index` is the place it ends up at among the tabs of the pane. */
export function move(layout: Layout, shell: string, pane: string, side: Side, index?: number): Layout {
  const from = paneOf(layout, shell);
  const to = paneById(layout, pane);
  if (!from || !to) return layout;
  if (from.id === to.id && (side === "center" ? index === undefined : from.tabs.length === 1)) return layout;
  const without = updatePane(layout.root, from.id, (p) => retain(p, (id) => id !== shell));
  return unchanged(layout, side === "center" ? insert(layout, without, to.id, shell, index) : wrap(layout, without, to.id, side, shell));
}

/** A new shell in a new pane on that side. One already in the tree is moved; an empty pane takes it without splitting. */
export function split(layout: Layout, pane: string, side: Edge, shell: string): Layout {
  if (paneOf(layout, shell)) return move(layout, shell, pane, side);
  const to = paneById(layout, pane);
  if (!to) return layout;
  return to.tabs.length ? wrap(layout, layout.root, pane, side, shell) : insert(layout, layout.root, pane, shell);
}

export const focusPane = (layout: Layout, pane: string): Layout =>
  layout.focus === pane || !paneById(layout, pane) ? layout : { ...layout, focus: pane };

export function select(layout: Layout, shell: string): Layout {
  const pane = paneOf(layout, shell);
  if (!pane) return layout;
  const root = pane.active === shell ? layout.root : updatePane(layout.root, pane.id, (p) => ({ ...p, active: shell }));
  return root === layout.root && layout.focus === pane.id ? layout : { ...layout, root, focus: pane.id };
}

export function setRatio(layout: Layout, splitId: string, ratio: number): Layout {
  if (!Number.isFinite(ratio)) return layout;
  const next = Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));
  const root = update(layout.root, splitId, (n) => (n.kind === "split" && n.ratio !== next ? { ...n, ratio: next } : n));
  return root === layout.root ? layout : { ...layout, root };
}

export const equalize = (layout: Layout, splitId: string): Layout => setRatio(layout, splitId, 0.5);

/** Gives the pane's tabs to the first pane of its sibling and removes the pane; no shell ends. */
export function join(layout: Layout, pane: string): Layout {
  const find = (n: Node): Split | null => (n.kind === "pane" ? null : n.a.id === pane || n.b.id === pane ? n : (find(n.a) ?? find(n.b)));
  const parent = find(layout.root);
  const gone = paneById(layout, pane);
  if (!parent || !gone) return layout;
  const sibling = parent.a.id === pane ? parent.b : parent.a;
  const into = panesOf(sibling)[0]!;
  const merged = updatePane(sibling, into.id, (p) => ({ ...p, tabs: [...p.tabs, ...gone.tabs], active: p.active ?? gone.active }));
  return { ...layout, root: update(layout.root, parent.id, () => merged), focus: into.id };
}

/** The pane touching that side, the one sharing the longest edge. */
export function neighbour(layout: Layout, pane: string, side: Edge): Pane | null {
  const boxes = new Map<string, Rect>();
  const walk = (n: Node, r: Rect): void => {
    if (n.kind === "pane") return void boxes.set(n.id, r);
    const row = n.dir === "row";
    const at = (row ? r.w : r.h) * n.ratio;
    walk(n.a, row ? { ...r, w: at } : { ...r, h: at });
    walk(n.b, row ? { ...r, x: r.x + at, w: r.w - at } : { ...r, y: r.y + at, h: r.h - at });
  };
  walk(layout.root, { x: 0, y: 0, w: 1, h: 1 });
  const me = boxes.get(pane);
  if (!me) return null;
  const tiny = 1e-9; // fractions of the whole area: absorbs floating-point error
  const sideways = side === "left" || side === "right";
  let best: Pane | null = null;
  let longest = tiny;
  for (const other of panes(layout)) {
    const b = boxes.get(other.id)!;
    const gap = side === "left" ? me.x - (b.x + b.w) : side === "right" ? b.x - (me.x + me.w) : side === "up" ? me.y - (b.y + b.h) : b.y - (me.y + me.h);
    const shared = sideways ? Math.min(me.y + me.h, b.y + b.h) - Math.max(me.y, b.y) : Math.min(me.x + me.w, b.x + b.w) - Math.max(me.x, b.x);
    if (Math.abs(gap) < tiny && shared > longest + tiny) [best, longest] = [other, shared];
  }
  return best;
}

export function cyclePane(layout: Layout, by: 1 | -1): Layout {
  const all = panes(layout);
  const at = all.findIndex((p) => p.id === layout.focus);
  return focusPane(layout, all[(at + by + all.length) % all.length]!.id);
}

export function rects(layout: Layout, width: number, height: number, gap: number): { panes: PaneRect[]; dividers: DividerRect[] } {
  const out: { panes: PaneRect[]; dividers: DividerRect[] } = { panes: [], dividers: [] };
  const whole = (n: number) => Math.max(0, Math.floor(n));
  const walk = (n: Node, r: Rect): void => {
    if (n.kind === "pane") return void out.panes.push({ id: n.id, ...r });
    const row = n.dir === "row";
    const length = row ? r.w : r.h;
    const bar = Math.min(whole(gap), length);
    const first = Math.round((length - bar) * n.ratio);
    const second = length - bar - first;
    walk(n.a, row ? { ...r, w: first } : { ...r, h: first });
    out.dividers.push({ id: n.id, dir: n.dir, ...(row ? { ...r, x: r.x + first, w: bar } : { ...r, y: r.y + first, h: bar }) });
    walk(n.b, row ? { ...r, x: r.x + first + bar, w: second } : { ...r, y: r.y + first + bar, h: second });
  };
  walk(layout.root, { x: 0, y: 0, w: whole(width), h: whole(height) });
  return out;
}

const bigEnough = (w: number, h: number) => w >= MIN_PANE_W && h >= MIN_PANE_H;

export function roomFor(layout: Layout, pane: string, side: Edge, width: number, height: number, gap: number): boolean {
  const r = rects(layout, width, height, gap).panes.find((p) => p.id === pane);
  if (!r) return false;
  const half = (length: number) => Math.floor((length - gap) / 2);
  return side === "left" || side === "right" ? bigEnough(half(r.w), r.h) : bigEnough(r.w, half(r.h));
}

export const fits = (layout: Layout, width: number, height: number, gap: number): boolean =>
  rects(layout, width, height, gap).panes.every((p) => bigEnough(p.w, p.h));

/** Where a dragged tab lands: the outer quarter of a side gives that side, the nearest edge in a corner. */
export function dropSide(rect: Rect, x: number, y: number): Side {
  if (rect.w <= 0 || rect.h <= 0) return "center";
  const fx = (x - rect.x) / rect.w;
  const fy = (y - rect.y) / rect.h;
  const [side, distance] = ([["left", fx], ["right", 1 - fx], ["up", fy], ["down", 1 - fy]] as const).reduce((a, b) => (b[1] < a[1] ? b : a));
  return distance < EDGE_ZONE ? side : "center";
}

/** True when `value` is a well-formed layout: unique ids and shells, no empty half, at most `MAX_DEPTH` levels. */
function isLayout(value: unknown): value is Layout {
  const ids = new Set<string>();
  const paneIds = new Set<string>();
  const shells = new Set<string>();
  const fresh = (set: Set<string>, id: unknown) => typeof id === "string" && !set.has(id) && !!set.add(id);
  const node = (n: any, depth: number): boolean => {
    if (depth > MAX_DEPTH || !n || typeof n !== "object" || !fresh(ids, n.id)) return false;
    if (n.kind === "split") {
      return (n.dir === "row" || n.dir === "column") && typeof n.ratio === "number" && n.ratio >= MIN_RATIO && n.ratio <= MAX_RATIO
        && node(n.a, depth + 1) && node(n.b, depth + 1);
    }
    if (n.kind !== "pane" || !Array.isArray(n.tabs) || (depth > 1 && !n.tabs.length)) return false;
    paneIds.add(n.id);
    return n.tabs.every((s: unknown) => fresh(shells, s)) && (n.active === null || n.tabs.includes(n.active));
  };
  const layout = value as any;
  return !!layout && layout.v === 1 && node(layout.root, 1) && paneIds.has(layout.focus);
}

export function readLayout(root: string): Layout {
  try {
    const saved = localStorage.getItem(storageKey(root));
    if (saved === null) return emptyLayout();
    const value: unknown = JSON.parse(saved);
    return isLayout(value) ? value : emptyLayout();
  } catch (e) {
    console.warn(`terminal layout: reading the layout of ${root} failed: ${String(e)}`);
    return emptyLayout();
  }
}

export function writeLayout(root: string, layout: Layout): void {
  try {
    localStorage.setItem(storageKey(root), JSON.stringify(layout));
  } catch (e) {
    console.warn(`terminal layout: saving the layout of ${root} failed: ${String(e)}`);
  }
}
