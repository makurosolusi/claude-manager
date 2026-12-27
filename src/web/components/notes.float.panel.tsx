import { useCallback, useEffect, useRef, useState } from "react";
import { NotebookPen, Plus } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { GLOBAL_PROJECT } from "../../notes/notes.types.ts";
import { isNewNoteKey } from "@/components/notes.float.tsx";
import { FloatNote } from "@/components/notes.float.note.tsx";
import { NotesList, useNoteQuickActions } from "@/components/notes.list.tsx";
import { RecordButton } from "@/components/recording.start.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FloatPanel } from "@/components/workspace.float.shell.tsx";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { noteHeading } from "@/lib/notes.float.ts";
import { draftWaits } from "@/lib/notes.open.use.ts";
import { useNoteRoots, useNotesList } from "@/lib/notes.list.use.ts";
import { NO_FILTER, projectOf, type NoteAt, type NoteFilter } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";

const PANEL_ID = "notes-float";
/** Fields that keep their own keys (N types an "n" there), and the Record dialog, which opens inside the panel. */
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], dialog";

const SAY = words(
  { notes: "Notes", newNote: "New note", newKey: "New note (N)", all: "All notes" },
  { notes: "Notes", newNote: "Catatan baru", newKey: "Catatan baru (N)", all: "Semua catatan" },
);

/** Where a note started here goes when the list shows no single project: the open project, else no project. */
const panelProject = (): string => parseHash(location.hash).params.get("root") ?? GLOBAL_PROJECT;

export function NotesPanel({ noteId, setNoteId, close }: { noteId: string | null; setNoteId: (id: string | null) => void; close: () => void }) {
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
    <FloatPanel id={PANEL_ID} icon={NotebookPen} label={t.notes}title={inNote ? drafting && !title?.trim() ? t.newNote : noteHeading(title) : undefined} fullHref={hashHref("/notes", shownId ? { id: shownId } : {})} close={close}
      back={inNote ? { label: t.all, onClick: back } : undefined} bare={inNote} cursor={noteId ? null : drafting ? "new" : "list"}>
      {inNote
        ? <FloatNote key={noteId ?? "draft"} id={noteId} draft={noteId || draft === null ? undefined : { project: draft, onStored: setStored }} at={hit?.id === noteId ? hit : undefined} onTitle={setTitle} />
        : (
          <>
            <div className="grid flex-none grid-cols-[minmax(0,1fr)_auto] gap-2">
              <Button size="sm" onClick={create} aria-keyshortcuts="N" title={t.newKey}><Plus aria-hidden />{t.newNote}</Button>
              <RecordButton target={{ project }} onStarted={setNoteId} />
            </div>
            <NotesList {...list} roots={roots} filter={filter} onFilter={(patch) => setFilter((f) => ({ ...f, ...patch }))} selectedId={null} now={now} onOpen={(id, line) => { setHit(line ? { id, line } : undefined); setNoteId(id); }} actions={quick.actions} surface="panel" />
            {quick.toast}
          </>
        )}
    </FloatPanel>
  );
}
