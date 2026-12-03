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
