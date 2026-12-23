import { useCallback, useState } from "react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";
import { readSource, saveSource, type BrowserSource } from "./workspace.browser.ts";

export type PanelTab = "files" | "editor" | "changes" | "terminal" | "preview";

/** The open file and change entry, with the project they belong to. */
export interface PanelSelection { root: string | undefined; file: string | null; entry: string | null }
const NONE: PanelSelection = { root: undefined, file: null, entry: null };

/** `sel` for project `root`: a file or entry picked in another project is dropped, never opened in this one. */
export const selectionFor = (sel: PanelSelection, root: string | undefined): PanelSelection => (sel.root === root ? sel : { ...NONE, root });

/** Where the right panel is: open or not, its tab, the file in the editor and the change entry to show (both belong to `rootId`). Closed by default. */
export function usePanelController(rootId?: string) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PanelTab>("files");
  const [selection, setSelection] = useState<PanelSelection>(NONE);
  const [source, setSourceState] = useState<BrowserSource>(readSource);
  const [max, setMax] = useState(false);
  const [min, setMin] = useState(false);
  /** The Browser tab's source: kept between visits. */
  const setSource = useCallback((s: BrowserSource) => { saveSource(s); setSourceState(s); }, []);
  /** "My app": a started or added preview shows in the Browser tab's first source. */
  const showApp = useCallback(() => { setSource("app"); setTab("preview"); }, [setSource]);
  /** "Watch agent browser": opens the panel on the agent's live view. */
  const showAgent = useCallback(() => { setSource("agent"); setTab("preview"); setOpen(true); }, [setSource]);
  const { file, entry } = selectionFor(selection, rootId);
  const setFile = useCallback((f: string | null) => setSelection((s) => ({ ...selectionFor(s, rootId), file: f })), [rootId]);
  /** The pill under a reply: show that reply's changes. */
  const openChanges = useCallback((entryId: string) => { setSelection((s) => ({ ...selectionFor(s, rootId), entry: entryId })); setTab("changes"); setOpen(true); }, [rootId]);
  /** A file chip in the chat: open that file in the editor. */
  const openFile = useCallback((path: string) => { setFile(path); setTab("editor"); setOpen(true); }, [setFile]);
  return { open, setOpen, tab, setTab, file, setFile, entry, openChanges, openFile, source, setSource, showApp, showAgent, max, setMax, min, setMin, toggle: () => setOpen((o) => !o) };
}
export type PanelController = ReturnType<typeof usePanelController>;

/** The panel's tabs in key order: Alt+1 is the first. */
export const PANEL_TAB_ORDER: readonly PanelTab[] = ["files", "editor", "changes", "terminal", "preview"];

/** The tab an Alt+digit key press asks for (by physical key, since Alt+digit types a symbol on a Mac); null for anything else. */
export function tabForAltKey(e: { altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; code: string }): PanelTab | null {
  if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return null;
  const n = /^Digit([1-9])$/.exec(e.code)?.[1];
  return n ? PANEL_TAB_ORDER[Number(n) - 1] ?? null : null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const SAY = words(
  {
    changes: (n: number) => (n === 0 ? "no changes" : plural(n, "change")),
    open: (n: number) => (n === 0 ? "no files open" : `${plural(n, "file")} open`),
    preview: (up: boolean) => (up ? "preview on" : "preview off"),
    shells: (n: number) => (n === 0 ? "no shell" : plural(n, "shell")),
  },
  {
    changes: (n) => (n === 0 ? "tanpa perubahan" : `${fmtInt(n)} perubahan`),
    open: (n) => (n === 0 ? "tanpa file terbuka" : `${fmtInt(n)} file terbuka`),
    preview: (up) => (up ? "pratinjau aktif" : "pratinjau mati"),
    shells: (n) => (n === 0 ? "tanpa shell" : `${fmtInt(n)} shell`),
  },
);
/** The panel's one-line state: "1 change · 2 files open · preview off · no shell". */
export function panelSummary(s: { changes: number; openFiles: number; previewUp: boolean; shells: number }): string {
  const t = SAY();
  return [t.changes(s.changes), t.open(s.openFiles), t.preview(s.previewUp), t.shells(s.shells)].join(" · ");
}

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
