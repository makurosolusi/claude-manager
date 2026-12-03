import { useCallback, useState } from "react";

export type PanelTab = "files" | "editor" | "changes";

/** Where the right panel is: open or not, its tab, the file in the editor and the change entry to show. Closed by default. */
export function usePanelController() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PanelTab>("files");
  const [file, setFile] = useState<string | null>(null);
  const [entry, setEntry] = useState<string | null>(null);
  /** The pill under a reply: show that reply's changes. */
  const openChanges = useCallback((entryId: string) => { setEntry(entryId); setTab("changes"); setOpen(true); }, []);
  return { open, setOpen, tab, setTab, file, setFile, entry, openChanges, toggle: () => setOpen((o) => !o) };
}
export type PanelController = ReturnType<typeof usePanelController>;

/** The text an `@` mention puts in the message box. */
export const mentionText = (path: string): string => `@${path} `;

/** Open-file tabs after `path` is opened: appended once, order kept. */
export const withTab = (files: readonly string[], path: string): string[] => (files.includes(path) ? [...files] : [...files, path]);

/** True when `path` is `base` or inside the folder `base`. */
export const isUnder = (path: string, base: string): boolean => path === base || path.startsWith(`${base}/`);

/** Tabs after closing every tab at or under `path`, and which file is shown next: the active one if it stays, else the closest neighbour on the right, then left. */
export function withoutTabs(files: readonly string[], active: string | null, path: string): { files: string[]; active: string | null } {
  const rest = files.filter((f) => !isUnder(f, path));
  if (active === null || !isUnder(active, path)) return { files: rest, active };
  const at = files.indexOf(active);
  const after = files.slice(at + 1).find((f) => !isUnder(f, path));
  const before = files.slice(0, at).reverse().find((f) => !isUnder(f, path));
  return { files: rest, active: after ?? before ?? null };
}

/** `path` after a rename of `from` to `to` (a file, or anything inside a renamed folder); other paths are returned as they are. */
export const renamedPath = (path: string, from: string, to: string): string => (isUnder(path, from) ? to + path.slice(from.length) : path);
