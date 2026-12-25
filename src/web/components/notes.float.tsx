import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { NotebookPen } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { inOwnKeys, isNotesShortcut, NOTES_PANEL_EVENT, notesShortcutLabel, type PanelRequest } from "@/lib/notes.float.ts";
import { notesMark, notesWords } from "@/lib/workspace.floats.ts";
import { useFloatPeers } from "@/lib/workspace.floats.use.ts";
import { HeaderBadge } from "@/components/workspace.float.shell.tsx";
import { lazyPage } from "@/lib/lazy.page.tsx";

const Panel = lazyPage("NotesPanel", () => import("@/components/notes.float.panel.tsx").then((m) => m.NotesPanel), { quiet: true });

export const NOTES_SHORTCUT = notesShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

/** N starts a note while focus is in the panel's list (not in a field). */
export const isNewNoteKey = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean =>
  e.key.toLowerCase() === "n" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;

/** Header button plus the floating Notes panel: ⌘⇧N or the button toggles it, a saved clipping can open it on a note. `badge`: notes changed since Notes was last opened. */
export function NotesFloat({ badge = 0 }: { badge?: number }) {
  const [open, setOpen] = useState(false);
  useFloatPeers("notes", open, setOpen);
  const [noteId, setNoteId] = useState<string | null>(null);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  const close = useCallback(() => { setOpen(false); document.getElementById("notes-float-toggle")?.focus(); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (isNotesShortcut(e) && !inOwnKeys(e.target)) { e.preventDefault(); toggle(); } };
    const ask = (e: Event) => {
      const req = (e as CustomEvent<PanelRequest>).detail;
      req.handled = true;
      if (req.id) { setNoteId(req.id); setOpen(true); } else toggle();
    };
    document.addEventListener("keydown", key);
    window.addEventListener(NOTES_PANEL_EVENT, ask);
    return () => { document.removeEventListener("keydown", key); window.removeEventListener(NOTES_PANEL_EVENT, ask); };
  }, [toggle]);
  return (
    <>
      <IconButton id="notes-float-toggle" label={notesWords(badge)} kbd={NOTES_SHORTCUT} pressed={open} aria-expanded={open} aria-controls="notes-float" onClick={toggle} className="relative max-sm:hidden">
        <NotebookPen aria-hidden className="size-4" /><HeaderBadge mark={notesMark(badge)} />
      </IconButton>
      {open && createPortal(<Panel noteId={noteId} setNoteId={setNoteId} close={close} />, document.body)}
    </>
  );
}
