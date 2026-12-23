import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { NotebookPen, Plus } from "lucide-react";
import { GLOBAL_PROJECT } from "../../notes/notes.types.ts";
import { FloatNote } from "@/components/notes.float.note.tsx";
import { NotesList, useNoteQuickActions } from "@/components/notes.list.tsx";
import { RecordButton } from "@/components/recording.start.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { inOwnKeys, isNotesShortcut, noteHeading, NOTES_PANEL_EVENT, notesShortcutLabel, type PanelRequest } from "@/lib/notes.float.ts";
import { createNote } from "@/lib/notes.client.ts";
import { useNoteRoots, useNotesList } from "@/lib/notes.list.use.ts";
import { NO_FILTER, projectOf, type NoteAt, type NoteFilter } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { notesMark, notesWords } from "@/lib/workspace.floats.ts";
import { useFloatPeers } from "@/lib/workspace.floats.use.ts";
import { FloatPanel, HeaderBadge } from "@/components/workspace.float.shell.tsx";

export const NOTES_SHORTCUT = notesShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));
const PANEL_ID = "notes-float";
/** Fields that keep their own keys (N types an "n" there), and the Record dialog, which opens inside the panel. */
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], dialog";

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
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const roots = useNoteRoots();
  const list = useNotesList(filter, false, version);
  const project = projectOf(filter.scope) ?? panelProject();
  const quick = useNoteQuickActions(() => setVersion((v) => v + 1));
  const [title, setTitle] = useState<string | null>(null);
  const [hit, setHit] = useState<(NoteAt & { id: string }) | undefined>(); // the search hit he opened, for that note only
  const back = () => { setNoteId(null); setTitle(null); setHit(undefined); setVersion((v) => v + 1); };
  const create = useCallback(async () => {
    setCreating(true); setProblem(null);
    try {
      setNoteId((await createNote({ project })).note.id);
    } catch (e) { setProblem(couldnt("start a note", whyFailed(e))); } finally { setCreating(false); }
  }, [setNoteId, project]);
  useEffect(() => {
    if (noteId) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      if (isNewNoteKey(e) && t?.closest(`#${PANEL_ID}`) && !t.closest(TYPING)) { e.preventDefault(); void create(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [noteId, create]);
  return (
    <FloatPanel id={PANEL_ID} label="Notes" title={noteId ? noteHeading(title) : undefined} fullHref={hashHref("/notes", noteId ? { id: noteId } : {})} close={close}
      back={noteId ? { label: "All notes", onClick: back } : undefined} bare={!!noteId}>
      {noteId
        ? <FloatNote key={noteId} id={noteId} at={hit?.id === noteId ? hit : undefined} onTitle={setTitle} />
        : (
          <>
            {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
            <div className="grid flex-none grid-cols-[minmax(0,1fr)_auto] gap-2">
              <Button size="sm" onClick={() => void create()} disabled={creating} aria-keyshortcuts="N" title="New note (N)"><Plus aria-hidden />{creating ? "Starting…" : "New note"}</Button>
              <RecordButton target={{ project }} onStarted={setNoteId} />
            </div>
            <NotesList {...list} roots={roots} filter={filter} onFilter={(patch) => setFilter((f) => ({ ...f, ...patch }))} selectedId={null} now={now} onOpen={(id, line) => { setHit(line ? { id, line } : undefined); setNoteId(id); }} onNew={() => void create()} actions={quick.actions} surface="panel" />
            {quick.toast}
          </>
        )}
    </FloatPanel>
  );
}
