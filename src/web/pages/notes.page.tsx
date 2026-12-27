import { useEffect, useMemo, useState } from "react";
import { NotebookPen, Trash2 } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { NoteTemplate } from "../../notes/notes.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { NoteNoticeBar } from "@/components/notes.notice.tsx";
import { NewNote } from "@/components/notes.new.tsx";
import { NotesList, useNoteQuickActions, type NoteQuickActions } from "@/components/notes.list.tsx";
import { NotesPane } from "@/components/notes.pane.tsx";
import { NotesTrash } from "@/components/notes.trash.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { RecordButton } from "@/components/recording.start.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { useAutoOpen, useWide, writeLast } from "@/lib/last.opened.ts";
import { useNoteActions } from "@/lib/notes.actions.use.ts";
import { createNote, restoreNote } from "@/lib/notes.client.ts";
import { useNoteRoots, useNotesList } from "@/lib/notes.list.use.ts";
import { useOpenNote } from "@/lib/notes.open.use.ts";
import { atOf, filterOf,filterParams, newestFirst, NO_FILTER, projectOf, type NoteFilter, type Scope } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

export const NOTES_ROUTE = "/notes";
const LAST_NOTE_KEY = "cm.notes.last";

const SAY = words(
  {
    restored: "Restored.", title: "Notes", description: "Plain markdown files kept on this computer, never in your repository.", trash: "Trash",
    readOnly: "This dashboard is read-only: you can read notes but not change them.", list: "Note list", openNote: "Open note", deleted: "Deleted notes", none: "No note open",
    restoreLine: "Restore a note to open it again.", pickLine: "Pick a note on the left, or start a new one.",
  },
  {
    restored: "Dipulihkan.", title: "Notes", description: "File markdown biasa yang disimpan di komputer ini, tidak pernah di repositori Anda.", trash: "Trash",
    readOnly: "Dashboard ini hanya bisa dibaca: Anda bisa membaca catatan tetapi tidak mengubahnya.", list: "List catatan", openNote: "Catatan terbuka", deleted: "Catatan terhapus", none: "Tidak ada catatan terbuka",
    restoreLine: "Pulihkan sebuah catatan untuk membukanya lagi.", pickLine: "Pilih catatan di kiri, atau buat yang baru.",
  },
);

type Patch = Record<string, string | undefined>;
/** The link of the page with `patch` applied. `at` belongs to one opening of a note: a patch that names a note drops it unless it brings its own. */
export const notesHref = (params: URLSearchParams, patch: Patch): string => withParams({ path: NOTES_ROUTE, params }, "id" in patch ? { at: undefined, ...patch } : patch);
/** Opens note `id`, at the spoken line `at` when the search found one. */
export const openPatch = (id: string, at?: string): Patch => ({ id, at });
/** True when note `id` is open at `at` already: following its link again would change nothing. */
export const isHere = (params: URLSearchParams, id: string, at?: string): boolean => params.get("id") === id && atOf(params) === at;
const go = (params: URLSearchParams, patch: Patch) => { location.hash = notesHref(params, patch); };

/** The link after a filter change. Another project closes the open note: its tasks and plans go to the project on screen. */
export function filterHref(params: URLSearchParams, patch: Partial<NoteFilter>): string {
  const next = { ...filterOf(params), ...patch };
  return notesHref(params, { ...filterParams(next), ...("q" in patch ? { at: undefined } : {}), ...(patch.scope && projectOf(patch.scope) !== projectOf(filterOf(params).scope) ? { id: undefined } : {}) });
}

/**
 * The project folder tasks and plans of a note go to: the scope's own, else the folder a manager runs in, else the first. A project the
 * page knows no folder of is a key (it starts with `-`), which is no place for a task.
 */
export function cwdFor(scope: Scope, roots: readonly WorkspaceRoot[]): string | undefined {
  return scope.kind === "project" && !scope.id.startsWith("-") ? scope.id : (roots.find((r) => r.manager) ?? roots[0])?.id;
}

/** `#/notes`: notes as markdown files with a filtered, grouped list beside the open note. The filters live in the link (`?root= &scope= &kind= &tag= &by= &author= &q=`); `?id=` opens a note, `?trash=1` shows deleted ones. */
export function NotesPage({ params }: { params: URLSearchParams }) {
  const now = useNow();
  const canWrite = useWriteStatus().status === "write";
  const filter = filterOf(params);
  const { scope } = filter;
  const id = params.get("id");
  const trash = params.get("trash") === "1";
  const chat = params.get("chat") ?? undefined;
  const roots = useNoteRoots();
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const refresh = () => setVersion((v) => v + 1);
  const list = useNotesList(filter, trash, version);
  const project = projectOf(scope);
  // On a wide screen a note is open at once; the address still wins, and on a phone the list stays first.
  const wide = useWide();
  const ready = !trash && !list.loading && list.answered === (project ?? "");
  const auto = useAutoOpen({ storeKey: LAST_NOTE_KEY, on: wide && !trash, explicit: id, ids: ready ? newestFirst(list.items) : undefined, scope: project ?? "" });
  const shownId = trash ? null : id ?? auto.id;
  const open = useOpenNote(shownId);
  // Only a note he chose counts as "opened last"; one that is gone falls back to the next without a word.
  useEffect(() => { if (id && open.note?.id === id) writeLast(LAST_NOTE_KEY, id); }, [id, open.note?.id]);
  useEffect(() => { if (!id && auto.id && open.loadGone) auto.drop(auto.id); }, [open.loadGone]);
  const cwd = cwdFor(scope, roots);
  const quick = useNoteQuickActions(refresh);
  const actions = useNoteActions({ open, cwd, chat, onTrashed: (n) => { auto.drop(n.id); quick.trashed(n); go(params, { id: undefined }); } });
  // The open note has its own autosave: pin and trash go through it, or its next save would meet a newer file.
  const rowActions: NoteQuickActions = {
    ...quick.actions,
    onPin: (n) => (n.id === open.note?.id ? void actions.pin() : quick.actions.onPin(n)),
    onTrash: (n) => (n.id === open.note?.id ? void actions.trash() : quick.actions.onTrash(n)),
  };
  // The list shows titles, tags and pins: read it again when a save changes the note.
  useEffect(() => { if (open.note) refresh(); }, [open.note?.etag]);
  const taskHref = useMemo(() => (no: number) => hashHref("/workspace", { view: "tasks", task: String(no), root: cwd }), [cwd]);

  // A new note opens in the unfiltered list of its project, so it is on screen.
  const show = (note: string) => { refresh(); go(params, { ...filterParams({ ...NO_FILTER, scope }), id: note, trash: undefined }); };
  const create = async (template: NoteTemplate) => {
    setBusy(true); setNotice(null);
    try { show((await createNote({ project, template })).note.id); } catch (e) { setNotice({ tone: "danger", text: whyFailed(e) }); } finally { setBusy(false); }
  };
  const restore = async (noteId: string) => {
    setBusy(true); setNotice(null);
    try { await restoreNote(noteId); refresh(); setNotice({ tone: "success", text: SAY().restored }); } catch (e) { setNotice({ tone: "danger", text: whyFailed(e) }); } finally { setBusy(false); }
  };
  // Typing replaces the history entry, so Back leaves the search in one step; a chosen filter is a step of its own.
  const onFilter = (patch: Partial<NoteFilter>) => {
    const href = filterHref(params, patch);
    if (Object.keys(patch).join() === "q") location.replace(href); else location.hash = href;
  };
  // The address names a note: on a phone it has the screen. A note opened by itself never does that.
  const showPane = !!id && !trash;
  const line = atOf(params);
  const [again, setAgain] = useState(0);
  const at = useMemo(() => (line ? { line } : undefined), [id, line, again]); // a new object goes to the line again
  const openNote = (note: string, hit?: string) => {
    if (isHere(params, note, hit)) setAgain((n) => n + 1); else go(params, openPatch(note, hit));
  };

  const t = SAY();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* On a phone the open note has the screen to itself; "All notes" leads back here. */}
      <div className={showPane ? "max-md:hidden" : undefined}>
        <PageHeader title={t.title} icon={NotebookPen} description={t.description}
          actions={<Button size="sm" variant={trash ? "secondary" : "outline"} aria-pressed={trash} onClick={() => go(params, { trash: trash ? undefined : "1", id: undefined })}><Trash2 aria-hidden />{t.trash}</Button>} />
      </div>
      {!canWrite && <p className="text-sm text-muted-foreground">{t.readOnly}</p>}
      <NoteNoticeBar notice={actions.notice ?? notice} onClose={() => { actions.clear(); setNotice(null); }} />
      <div className="grid min-w-0 gap-6 md:grid-cols-[18rem_minmax(0,1fr)] lg:grid-cols-[22rem_minmax(0,1fr)]">
        {/* From md up the list stays beside the note and scrolls by itself; on phones the page scrolls it. */}
        <aside className={`flex min-w-0 flex-col gap-3 md:sticky md:top-16 md:max-h-[calc(100dvh-5rem-var(--status-bar))] md:self-start ${showPane ? "max-md:hidden" : ""}`} aria-label={t.list}>
          {/* New note and Record share a row; the templates New note opens take the full width under it. */}
          {!trash && <div className="grid flex-none grid-cols-[minmax(0,1fr)_auto] gap-2 [&>div]:contents [&_ul]:col-span-2 [&_ul]:row-start-2">
            <NewNote disabled={!canWrite} busy={busy} onCreate={(t) => void create(t)} />
            <RecordButton target={{ project }} disabled={!canWrite} onStarted={show} />
          </div>}
          {trash
            ? <NotesTrash items={list.items} now={now} busy={busy || !canWrite} onRestore={(n) => void restore(n)} />
            : <NotesList {...list} roots={roots} filter={filter} onFilter={onFilter} selectedId={shownId} now={now} onOpen={openNote} actions={canWrite ? rowActions : undefined} />}
        </aside>
        <section className={`min-w-0 ${showPane ? "" : "max-md:hidden"}`} aria-label={t.openNote}>
          {shownId ? <NotesPane at={at} open={open} actions={actions} taskHref={taskHref} onBack={() => go(params, { id: undefined })} />
            : <EmptyState icon={NotebookPen} title={trash ? t.deleted : t.none} line={trash ? t.restoreLine : t.pickLine} />}
        </section>
      </div>
      {quick.toast}
    </div>
  );
}
