import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NotebookPen, Plus } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { GLOBAL_PROJECT } from "../../notes/notes.types.ts";
import { FloatNote } from "@/components/notes.float.note.tsx";
import { NotesList, useNoteQuickActions } from "@/components/notes.list.tsx";
import { RecordButton } from "@/components/recording.start.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { inOwnKeys, isNotesShortcut, noteHeading, NOTES_PANEL_EVENT, notesShortcutLabel, type PanelRequest } from "@/lib/notes.float.ts";
import { draftWaits } from "@/lib/notes.open.use.ts";
import { useNoteRoots, useNotesList } from "@/lib/notes.list.use.ts";
import { NO_FILTER, projectOf, type NoteAt, type NoteFilter } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import { notesMark, notesWords } from "@/lib/workspace.floats.ts";
import { useFloatPeers } from "@/lib/workspace.floats.use.ts";
import { FloatPanel, HeaderBadge } from "@/components/workspace.float.shell.tsx";

export const NOTES_SHORTCUT = notesShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));
const PANEL_ID = "notes-float";
/** Fields that keep their own keys (N types an "n" there), and the Record dialog, which opens inside the panel. */
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], dialog";

const SAY = words(
  { notes: "Notes", newNote: "New note", newKey: "New note (N)", all: "All notes" },
  { notes: "Catatan", newNote: "Catatan baru", newKey: "Catatan baru (N)", all: "Semua catatan" },
);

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

/** N starts a note while focus is in the panel's list (not in a field). */
export const isNewNoteKey = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean =>
  e.key.toLowerCase() === "n" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;

/** Where a note started here goes when the list shows no single project: the open project, else no project. */
const panelProject = (): string => parseHash(location.hash).params.get("root") ?? GLOBAL_PROJECT;

function Panel({ noteId, setNoteId, close }: { noteId: string | null; setNoteId: (id: string | null) => void; close: () => void }) {
  const now = useNow();
  const [filter, setFilter] = useState<NoteFilter>(NO_FILTER);
  const [version, setVersion] = useState(0);
  // The project of a new note, stored from its first letter; one whose words could not be stored yet opens again.
  const [draft, setDraft] = useState<string | null>(() => (draftWaits() ? panelProject() : null));
  const [stored, setStored] = useState<string | null>(null); // that note's id once it is
  const roots = useNoteRoots();
  const list = useNotesList(filter, false, version);
  const project = projectOf(filter.scope) ?? panelProject();
  const quick = useNoteQuickActions(() => setVersion((v) => v + 1));
  const [title, setTitle] = useState<string | null>(null);
  const [hit, setHit] = useState<(NoteAt & { id: string }) | undefined>(); // the search hit he opened, for that note only
  const back = () => { setNoteId(null); setDraft(null); setStored(null); setTitle(null); setHit(undefined); setVersion((v) => v + 1); };
  const create = useCallback(() => { setStored(null); setDraft(project); }, [project]);
  const drafting = !noteId && draft !== null;
  const inNote = !!noteId || drafting;
  const shownId = noteId ?? stored;
  // Put away while a new note is open: it opens there again, like any other note.
  const last = useRef<string | null>(null);
  last.current = drafting ? stored : null;
  useEffect(() => () => { if (last.current) setNoteId(last.current); }, [setNoteId]);
  useEffect(() => {
    if (inNote) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (isNewNoteKey(e) && t?.closest(`#${PANEL_ID}`) && !t.closest(TYPING)) { e.preventDefault(); create(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [inNote, create]);
  const t = SAY();
  return (
    <FloatPanel id={PANEL_ID} label={t.notes} title={inNote ? drafting && !title?.trim() ? t.newNote : noteHeading(title) : undefined} fullHref={hashHref("/notes", shownId ? { id: shownId } : {})} close={close}
      back={inNote ? { label: t.all, onClick: back } : undefined} bare={inNote} cursor={noteId ? null : drafting ? "new" : "list"}>
      {inNote
        ? <FloatNote key={noteId ?? "draft"} id={noteId} draft={noteId || draft === null ? undefined : { project: draft, onStored: setStored }} at={hit?.id === noteId ? hit : undefined} onTitle={setTitle} />
        : (
          <>
            <div className="grid flex-none grid-cols-[minmax(0,1fr)_auto] gap-2">
              <Button size="sm" onClick={create} aria-keyshortcuts="N" title={t.newKey}><Plus aria-hidden />{t.newNote}</Button>
              <RecordButton target={{ project }} onStarted={setNoteId} />
            </div>
            <NotesList {...list} roots={roots} filter={filter} onFilter={(patch) => setFilter((f) => ({ ...f, ...patch }))} selectedId={null} now={now} onOpen={(id, line) => { setHit(line ? { id, line } : undefined); setNoteId(id); }} onNew={create} actions={quick.actions} surface="panel" />
            {quick.toast}
          </>
        )}
    </FloatPanel>
  );
}
