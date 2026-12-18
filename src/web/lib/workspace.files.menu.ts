import { IMAGE_EXT, joinPath, parentOf, type TreeItem } from "./workspace.files.ts";

// Pure rules behind the Files panel's context menu: where "new" and "paste" land, which path a copy puts on the clipboard,
// what can be shown in a browser tab, and what a typed name may be. No React, no requests.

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
  if (!name.trim()) return "Type a name.";
  if (/[\\/]/.test(name)) return "A name can't contain a slash.";
  if (name === "." || name === "..") return `"${name}" can't be used as a name.`;
  if (name.toLowerCase() === ".git") return "\".git\" can't be created here.";
  if (name.includes("\0") || name.length > NAME_MAX) return "That name can't be used.";
  return null;
}

/** The items a Copy acts on: the whole selection when the clicked row is part of it, else just the row. */
export const copyTargets = (item: TreeItem, selected: readonly TreeItem[]): TreeItem[] => (selected.length > 1 && selected.some((s) => s.path === item.path) ? [...selected] : [item]);

/** Which entries a menu may show: the ones that run on this computer only when the dashboard is opened here. */
export const hostActionsAvailable = (local: boolean | null): boolean => local === true;
