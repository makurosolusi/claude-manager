import type { TreeItem } from "./workspace.files.ts";

// Sorting and size text of the Files tree. Folders always come first; the choice is kept in localStorage.

export type SortKey = "name" | "size" | "modified";
export interface Sort { key: SortKey; dir: "asc" | "desc" }

export const DEFAULT_SORT: Sort = { key: "name", dir: "asc" };
export const SORT_STORAGE_KEY = "cm.files.sort";
const KEYS: readonly SortKey[] = ["name", "size", "modified"];
const UNITS = ["B", "KB", "MB", "GB", "TB"];
const KIB = 1024;
const collator = new Intl.Collator("en", { numeric: true });

/** "1.5 MB" for a byte count (no decimal under 1 KB, one below 10 of a unit). */
export function formatSize(bytes: number): string {
  let n = bytes;
  let u = 0;
  while (n >= KIB && u < UNITS.length - 1) { n /= KIB; u++; }
  return `${u === 0 || n >= 10 ? Math.round(n) : n.toFixed(1)} ${UNITS[u]}`;
}

/** The items in `sort` order: folders first (by name, or by date when sorting by it), then files; ties fall back to the name. */
export function sortItems(items: readonly TreeItem[], sort: Sort): TreeItem[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  const time = (i: TreeItem) => (i.mtime ? Date.parse(i.mtime) : 0);
  const by = (a: TreeItem, b: TreeItem) => {
    // A folder has no size here (no recursive sizing on list), so folders keep name order under a size sort.
    if (sort.key === "size" && a.kind !== "dir" && b.kind !== "dir") return (a.size ?? 0) - (b.size ?? 0);
    if (sort.key === "modified") return time(a) - time(b);
    return collator.compare(a.name, b.name);
  };
  return [...items].sort((a, b) => Number(a.kind !== "dir") - Number(b.kind !== "dir") || sign * by(a, b) || collator.compare(a.name, b.name));
}

/** The saved choice, or the default when nothing valid is stored. */
export function loadSort(store: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): Sort {
  try {
    const v = JSON.parse(store?.getItem(SORT_STORAGE_KEY) ?? "null") as Partial<Sort> | null;
    if (v && KEYS.includes(v.key as SortKey) && (v.dir === "asc" || v.dir === "desc")) return { key: v.key as SortKey, dir: v.dir };
  } catch {
    // unreadable storage or JSON: the default is the right answer
  }
  return DEFAULT_SORT;
}

/** Keeps the choice; a full or blocked storage just means it is not remembered. */
export function saveSort(sort: Sort, store: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try {
    store?.setItem(SORT_STORAGE_KEY, JSON.stringify(sort));
  } catch {
    // not remembered; the sort itself still applies
  }
}

/** Choosing the key already in use flips the direction; a new key starts ascending. */
export const pickSort = (cur: Sort, key: SortKey): Sort => (cur.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" });
