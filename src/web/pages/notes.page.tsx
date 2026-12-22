import { useEffect, useMemo, useState } from "react";
import { NotebookPen, Trash2 } from "lucide-react";
import { authorKind } from "../../notes/notes.author.ts";
import { NOTE_AUTHOR_KINDS,type NoteTemplate } from "../../notes/notes.types.ts";
import { NoteNoticeBar } from "@/components/notes.notice.tsx";
import { NewNote } from "@/components/notes.new.tsx";
import { NotesList } from "@/components/notes.list.tsx";
import { NotesPane } from "@/components/notes.pane.tsx";
import { NotesTrash } from "@/components/notes.trash.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { RecordButton } from "@/components/recording.start.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { hashHref, withParams } from "@/lib/hash.route.ts";
import { useNoteActions } from "@/lib/notes.actions.use.ts";
import { createNote, restoreNote } from "@/lib/notes.client.ts";
import { useNotesList, type AuthorFilter } from "@/lib/notes.list.use.ts";
import { useOpenNote } from "@/lib/notes.open.use.ts";
import { projectOf, scopeOf, type Scope } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import { listRoots, type WorkspaceRoot } from "@/lib/workspace.client.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

export const NOTES_ROUTE = "/notes";
const ALL = "all";
const GLOBAL = "global";

const go = (params: URLSearchParams, patch: Record<string, string | undefined>) => { location.hash = withParams({ path: NOTES_ROUTE, params }, patch); };
const scopeValue = (s: Scope) => (s.kind === "project" ? s.id : s.kind);

/** The author filters in the URL: `?by=me|managers|workers` and `?author=<actor>` (an unknown `by` is ignored). */
export const authorFilterOf = (params: URLSearchParams): AuthorFilter => {
  const by = params.get("by");
  return { by: NOTE_AUTHOR_KINDS.find((k) => k === by) ?? null, author: params.get("author") || null };
};

/** The project folder tasks and plans of a note go to: the scope's own, else the folder a manager runs in, else the first. */
export function cwdFor(scope: Scope, roots: readonly WorkspaceRoot[]): string | undefined {
  return scope.kind === "project" ? scope.id : (roots.find((r) => r.manager) ?? roots[0])?.id;
}

/** `#/notes`: notes as markdown files, per project or global, with search, tags, templates, an editor and the note's actions. `?id=` opens one, `?trash=1` shows deleted ones. */
export function NotesPage({ params }: { params: URLSearchParams }) {
  const now = useNow();
  const canWrite = useWriteStatus().status === "write";
  const scope = scopeOf(params);
  const id = params.get("id");
  const trash = params.get("trash") === "1";
  const chat = params.get("chat") ?? undefined;
  const [roots, setRoots] = useState<WorkspaceRoot[]>([]);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  useEffect(() => { listRoots().then(setRoots, () => setRoots([])); }, []);
  const who = authorFilterOf(params);
  const list = useNotesList(scope, query, tag, trash, version, who);
  const open = useOpenNote(trash ? null : id);
  const cwd = cwdFor(scope, roots);
  const actions = useNoteActions({ open, cwd, chat, onTrashed: () => { setVersion((v) => v + 1); go(params, { id: undefined }); } });
  // The list shows titles, tags and pins: read it again when a save changes the note.
  useEffect(() => { if (open.note) setVersion((v) => v + 1); }, [open.note?.etag]);
  const taskHref = useMemo(() => (no: number) => hashHref("/workspace", { view: "tasks", task: String(no), root: cwd }), [cwd]);

  const project = projectOf(scope);
  const create = async (template: NoteTemplate) => {
    setBusy(true); setNotice(null);
    try {
      const r = await createNote({ project, template });
      setVersion((v) => v + 1);
      go(params, { id: r.note.id, trash: undefined });
    } catch (e) { setNotice({ tone: "danger", text: whyFailed(e) }); } finally { setBusy(false); }
  };
  const restore = async (noteId: string) => {
    setBusy(true); setNotice(null);
    try { await restoreNote(noteId); setVersion((v) => v + 1); setNotice({ tone: "success", text: "Restored." }); } catch (e) { setNotice({ tone: "danger", text: whyFailed(e) }); } finally { setBusy(false); }
  };
  const emptyText = query || tag || who.by || who.author ? "No notes match." : scope.kind === "global" ? "No global notes yet. Start one with New note." : "No notes here yet. Start one with New note.";
  const showPane = !!id && !trash;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader title="Notes" icon={NotebookPen} description="Plain markdown files kept on this computer, never in your repository."
        actions={
          <>
            <Select label="Show notes of" value={scopeValue(scope)} className="w-44" onChange={(e) => { const v = e.target.value; go(params, { id: undefined, root: v === ALL || v === GLOBAL ? undefined : v, scope: v === GLOBAL ? GLOBAL : undefined }); }}>
              <option value={ALL}>All notes</option>
              <option value={GLOBAL}>Global</option>
              {roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <Button size="sm" variant={trash ? "secondary" : "outline"} aria-pressed={trash} onClick={() => go(params, { trash: trash ? undefined : "1", id: undefined })}><Trash2 aria-hidden />Trash</Button>
          </>
        } />
      {!canWrite && <p className="text-sm text-muted-foreground">This dashboard is read-only: you can read notes but not change them.</p>}
      <NoteNoticeBar notice={actions.notice ?? notice} onClose={() => { actions.clear(); setNotice(null); }} />
      <div className="grid min-w-0 gap-6 md:grid-cols-[20rem_minmax(0,1fr)]">
        <aside className={`flex min-w-0 flex-col gap-3 ${showPane ? "max-md:hidden" : ""}`} aria-label="Note list">
          {/* New note and Record share a row; the templates New note opens take the full width under it. */}
          {!trash && <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 [&>div]:contents [&_ul]:col-span-2 [&_ul]:row-start-2">
            <NewNote disabled={!canWrite} busy={busy} onCreate={(t) => void create(t)} />
            <RecordButton target={{ project }} disabled={!canWrite} onStarted={(note) => { setVersion((v) => v + 1); go(params, { id: note, trash: undefined }); }} />
          </div>}
          {trash
            ? <NotesTrash items={list.items} now={now} busy={busy || !canWrite} onRestore={(n) => void restore(n)} />
            : <NotesList items={list.items} total={list.total} loading={list.loading} error={list.error} selectedId={id} query={query} tag={tag} now={now} onQuery={setQuery} onTag={setTag}
                onOpen={(n) => go(params, { id: n })} empty={emptyText}
                by={who.by} author={who.author} authors={list.authors} onBy={(by) => go(params, { by: by ?? undefined, author: by && who.author && authorKind(who.author) !== by ? undefined : who.author ?? undefined })} onAuthor={(a) => go(params, { author: a ?? undefined })} />}
        </aside>
        <section className={`min-w-0 ${showPane ? "" : "max-md:hidden"}`} aria-label="Open note">
          {showPane ? <NotesPane open={open} actions={actions} taskHref={taskHref} onBack={() => go(params, { id: undefined })} />
            : <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">{trash ? "Restore a note to open it again." : "Pick a note, or start a new one from a template."}</p>}
        </section>
      </div>
    </div>
  );
}
