import { words } from "../../lang/lang.ts";
import { IMAGE_EXT, joinPath, parentOf, type TreeItem } from "./workspace.files.ts";

// Pure rules behind the Files panel's context menu: where "new" and "paste" land, which path a copy puts on the clipboard,
// what can be shown in a browser tab, and what a typed name may be. No React, no requests.

const SAY = words(
  { empty: "Type a name.", slash: "A name can't contain a slash.", reserved: (name: string) => `"${name}" can't be used as a name.`, git: "\".git\" can't be created here.", bad: "That name can't be used." },
  { empty: "Ketik sebuah nama.", slash: "Nama tidak boleh berisi garis miring.", reserved: (name) => `"${name}" tidak bisa dipakai sebagai nama.`, git: "\".git\" tidak bisa dibuat di sini.", bad: "Nama itu tidak bisa dipakai." },
);

const PDF_EXT = /\.pdf$/i;
const NAME_MAX = 255;

/** The folder an action on `item` works in: the folder itself, or a file's parent ("" = the project folder). */
export const targetDirOf = (item: Pick<TreeItem, "kind" | "path"> | undefined): string => (!item ? "" : item.kind === "dir" ? item.path : parentOf(item.path));

/** The path relative to the project folder, as the tree writes it. */
export const relativePathOf = (item: Pick<TreeItem, "path">): string => item.path;

/** The full path on the computer of `rel` under project folder `root`; `root` is the project id the dashboard uses (its folder). */
export function absolutePathOf(root: string, rel: string): string {
  const win = root.includes("\\") && !root.includes("/");
  const base = root.replace(/[\\/]+$/, "");
  return win ? `${base}\\${rel.replaceAll("/", "\\")}` : joinPath(base, rel);
}

/** What a browser tab can show from a file name: images (not svg, which can carry scripts) and PDF. HTML is left to the Preview tab. */
export const browserTypeOf = (name: string): "pdf" | "image" | null => (PDF_EXT.test(name) ? "pdf" : IMAGE_EXT.test(name) ? "image" : null);

/** Why `name` cannot be the name of a new file or folder, or null. The server checks again; this answers before a request. */
export function nameProblem(name: string): string | null {
  if (!name.trim()) return SAY().empty;
  if (/[\\/]/.test(name)) return SAY().slash;
  if (name === "." || name === "..") return SAY().reserved(name);
  if (name.toLowerCase() === ".git") return SAY().git;
  if (name.includes("\0") || name.length > NAME_MAX) return SAY().bad;
  return null;
}

/** The items a Copy acts on: the whole selection when the clicked row is part of it, else just the row. */
export const copyTargets = (item: TreeItem, selected: readonly TreeItem[]): TreeItem[] => (selected.length > 1 && selected.some((s) => s.path === item.path) ? [...selected] : [item]);

/** Which entries a menu may show: the ones that run on this computer only when the dashboard is opened here. */
export const hostActionsAvailable = (local: boolean | null): boolean => local === true;

/** Where dropped files go. `under` is the `data-dir` under the pointer: a folder row is that folder, a file row its folder, the empty
 *  tree area "" (the project root). Outside the tree (toolbar, notes) nothing says which: with a folder selected the owner picks between
 *  the root and that folder, else it is the root. */
export function dropPlan(under: string | undefined, selectedDir: string): { dir: string } | { choose: string[] } {
  if (under !== undefined) return { dir: under };
  return selectedDir ? { choose: ["", selectedDir] } : { dir: "" };
}

/** After a menu closes, focus goes back to its row only when nothing else took it: the menu's action may have opened a name input
 *  (New File) or a dialog, and taking focus from that input cancels it. `active` is `document.activeElement`. */
export function shouldRefocusRow(active: Pick<Element, "tagName"> & { isContentEditable?: boolean; closest?: (s: string) => Element | null } | null): boolean {
  if (!active) return true;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable) return false;
  return !active.closest?.("dialog[open]");
}
