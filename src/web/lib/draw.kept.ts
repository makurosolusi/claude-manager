import { useRef, type ReactNode } from "react";

/** How deep `alike` looks into lists and plain objects; what lies deeper counts as changed unless it is the very same object. */
const DEEP = 4;
const isPlain = (v: object): v is Record<string, unknown> => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null; };

/** The same value, or a list, map or plain object made anew with the same things in it. A function is only like itself. */
export function alike(a: unknown, b: unknown, deep = DEEP): boolean {
  if (Object.is(a, b)) return true;
  if (deep === 0 || typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => alike(x, b[i], deep - 1));
  if (a instanceof Map) return b instanceof Map && a.size === b.size && [...a].every(([k, v]) => b.has(k) && alike(v, b.get(k), deep - 1));
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && alike(a[k], b[k], deep - 1));
}

interface Kept { from: readonly unknown[]; node: ReactNode }
/** Row `key`, drawn by `draw` from `from` alone: everything `draw` reads that can change must be in `from`, or the row goes stale. */
export type Keep = (key: string, from: readonly unknown[], draw: () => ReactNode) => ReactNode;

/**
 * Rows of a long list that are drawn once: while what a row is made `from` is alike, it is the very element of the render before,
 * which React then skips whole. A row not asked for in a render is forgotten.
 */
export function useKeptRows(): Keep {
  const rows = useRef<ReadonlyMap<string, Kept>>(new Map());
  const before = rows.current;
  const now = new Map<string, Kept>();
  rows.current = now;
  return (key, from, draw) => {
    const old = before.get(key);
    const row = old && old.from.length === from.length && old.from.every((x, i) => alike(x, from[i])) ? old : { from, node: draw() };
    now.set(key, row);
    return row.node;
  };
}
