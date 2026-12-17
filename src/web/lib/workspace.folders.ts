import type { Created, FolderListing } from "../../server/workspace.folders.ts";
import { apiJson } from "./workspace.files.ts";

export type { Created, FolderEntry, FolderListing, Place } from "../../server/workspace.folders.ts";
export { MAX_PROJECT_NAME, nameProblem } from "../../server/workspace.name.ts";

// Open folder… and New project… in a plain browser: the folder browser's calls and its pure helpers.

const BASE = "/api/workspace";
/** Where New project… puts a project when none was used before. */
export const DEFAULT_PARENT = "~/Documents";
const PARENT_KEY = "cm-workspace-new-parent";

/** Sub-folders of `path` (`~` allowed; empty = home). */
export const browseFolders = (path: string, hidden: boolean) =>
  apiJson<FolderListing>("GET", `${BASE}/browse?${new URLSearchParams({ ...(path ? { path } : {}), ...(hidden ? { hidden: "1" } : {}) })}`);
/** Opens a folder as a project; `openedAt` selects it (see `rootForOpened`). */
export const openPath = (path: string) => apiJson<{ path: string; openedAt: string }>("POST", `${BASE}/open`, { json: { path } });
/** Creates `parent/name`, optionally with `git init`, and opens it. */
export const createProject = (parent: string, name: string, git: boolean) => apiJson<Created>("POST", `${BASE}/create`, { json: { parent, name, git } });

/** `path` with the home folder written as `~`. */
export const tildePath = (path: string, home: string): string =>
  path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

/** Breadcrumb of `path`: from Home when inside it, else from `/`. */
export function crumbs(path: string, home: string): { name: string; path: string }[] {
  const inHome = path === home || path.startsWith(`${home}/`);
  const base = inHome ? home : "";
  const out = [{ name: inHome ? "Home" : "/", path: inHome ? home : "/" }];
  let at = base;
  for (const seg of path.slice(base.length).split("/").filter(Boolean)) {
    at = `${at}/${seg}`;
    out.push({ name: seg, path: at });
  }
  return out;
}

type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;
type TargetLike = { tagName?: string; isContentEditable?: boolean } | null;
/** True when ⌘O / Ctrl+O should open the Open folder dialog: not while a dialog is open, and not inside a text field (its own shortcut wins). */
export function isOpenFolderKey(e: KeyLike, target: TargetLike, dialogOpen: boolean): boolean {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "o" || dialogOpen) return false;
  return !(target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? ""));
}

const PAGE_STEP = 10;
/** The listbox index after a key (Arrow, Home, End, Page keys); null for any other key. Stays in [0, n-1]. */
export function moveIndex(i: number, key: string, n: number): number | null {
  if (n === 0) return null;
  const to = ({ ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: n - 1, PageDown: i + PAGE_STEP, PageUp: i - PAGE_STEP } as Record<string, number>)[key];
  return to === undefined ? null : Math.max(0, Math.min(n - 1, to));
}

/** The parent New project… used last, else `fallback`. */
export function readLastParent(store?: Pick<Storage, "getItem">, fallback = DEFAULT_PARENT): string {
  try { return (store ?? localStorage).getItem(PARENT_KEY) || fallback; } catch { return fallback; }
}
/** True when New project… has remembered a parent before. */
export const hasLastParent = (store?: Pick<Storage, "getItem">): boolean => readLastParent(store, "") !== "";
/** `DEFAULT_PARENT` when the home has a Documents folder (it is among the listing's places), else `~` (a server has none). */
export const defaultParentFor = (places: { name: string }[]): string => (places.some((p) => p.name === "Documents") ? DEFAULT_PARENT : "~");
/** Remembers the parent for the next New project…; a storage failure only loses the memory. */
export function rememberParent(parent: string, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(PARENT_KEY, parent); } catch { /* private mode or quota: the location is just not remembered */ }
}
