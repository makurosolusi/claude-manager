import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { decisionsOf } from "../../notes/notes.parse.ts";
import { NoteActions } from "@/components/notes.actions.tsx";
import { NoteAuthorLine } from "@/components/notes.author.tsx";
import { NoteConflictBanner } from "@/components/notes.conflict.tsx";
import { NoteDecisions } from "@/components/notes.decisions.tsx";
import { NotesEditor } from "@/components/notes.editor.tsx";
import { NoteHistory } from "@/components/notes.history.tsx";
import { NoteItems } from "@/components/notes.items.tsx";
import { canRewrite, RecordingHead, RecordingText, usePlayer, useRecording } from "@/components/recording.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import type { SaveState } from "@/lib/notes.autosave.ts";
import type { useNoteActions } from "@/lib/notes.actions.use.ts";
import type { OpenNote } from "@/lib/notes.open.use.ts";
import { actionItems, parseTags, stamp } from "@/lib/notes.view.ts";
import { usePrivacy } from "@/lib/privacy.ts";

/** The words next to the title for where the text stands. */
export const SAVE_TEXT: Record<SaveState, string> = { saved: "Saved", dirty: "Unsaved changes…", saving: "Saving…", conflict: "Not saved: the note changed", error: "Not saved" };

interface Props {
  open: OpenNote;
  actions: ReturnType<typeof useNoteActions>;
  taskHref: (no: number) => string;
  onBack: () => void;
}

/** The open note: title, tags, actions, the player of its recording, the editor, its action items and decisions, the full text of the recording, and the history. */
export function NotesPane({ open, actions, taskHref, onBack }: Props) {
  const { note } = open;
  const [history, setHistory] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [tagText, setTagText] = useState("");
  // Privacy mode serves the note masked: read-only while it is on (unknown counts as on), and read again when it flips so a masked text is never what gets saved.
  const privacy = usePrivacy();
  const readOnly = privacy !== false;
  const seen = useRef(privacy);
  useEffect(() => { if (seen.current !== undefined && privacy !== undefined && seen.current !== privacy) void open.reload().catch((e) => setProblem(`Could not read the note again: ${e instanceof Error ? e.message : String(e)}`)); seen.current = privacy; }, [privacy]);
  useEffect(() => { setTagText(note?.tags.map((t) => `#${t}`).join(" ") ?? ""); setHistory(false); setProblem(null); }, [note?.id]);
  // An answer to a save may leave `recording` out, so a note once seen with a recording keeps it while it is open.
  const [recorded, setRecorded] = useState<string | null>(null);
  useEffect(() => { if (note?.recording) setRecorded(note.id); }, [note]);
  const hasRecording = !!note && (!!note.recording || recorded === note.id);
  const rec = useRecording(hasRecording && !readOnly ? note.id : null, open); // privacy mode also takes away what was already read, and stops the player
  const player = usePlayer(rec.detail);
  if (open.loadError) return <p role="alert" className="text-sm text-tone-danger-fg">{open.loadError}</p>;
  if (!note) return open.loading ? <div className="flex flex-col gap-3"><Skeleton label="Loading the note" className="h-9" /><Skeleton label="Loading the note" className="h-64" /></div> : null;
  const canAct = open.save !== "conflict"; // an action saves the pending edits first; it cannot while a conflict waits for a choice
  const commitTags = () => { const next = parseTags(tagText); if (next.join(" ") !== note.tags.join(" ")) open.edit({ tags: next }); setTagText(next.map((t) => `#${t}`).join(" ")); };
  return (
    <article className="flex min-w-0 flex-col gap-4" aria-label={`Note: ${open.title}`}>
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" className="md:hidden" onClick={onBack}><ArrowLeft aria-hidden />All notes</Button>
        <p role="status" aria-live="polite" className={`ml-auto text-meta ${open.save === "saved" ? "text-muted-foreground" : open.save === "dirty" || open.save === "saving" ? "text-fg-subtle" : "text-tone-danger-fg"}`}>{SAVE_TEXT[open.save]}{open.saveError ? `: ${open.saveError}` : ""}</p>
      </div>
      {/* A text area only so that a long title wraps; a title has no line breaks. */}
      <textarea rows={1} value={open.title} readOnly={readOnly} onChange={(e) => open.edit({ title: e.target.value.replace(/\s*\n\s*/g, " ") })} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
        aria-label="Title" placeholder="Untitled note" maxLength={200}
        className="field-sizing-content w-full min-w-0 resize-none border-0 bg-transparent py-1 text-title font-semibold outline-hidden placeholder:text-muted-foreground" />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground">
        <NoteAuthorLine note={note} now={Date.now()} />
        <span title={stamp(note.created)}>Created {new Date(note.created).toLocaleDateString()}</span>
        <span title={stamp(note.updated)}>Updated {new Date(note.updated).toLocaleString()}</span>
        <Input value={tagText} readOnly={readOnly} onChange={(e) => setTagText(e.target.value)} onBlur={commitTags} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget.blur())} placeholder="#tags, separated by spaces" aria-label="Tags" className="h-7 max-w-64 flex-1 text-meta md:text-meta" />
      </div>
      <NoteActions pinned={note.pinned} historyOpen={history} busy={actions.busy} onPin={() => void actions.pin()} onHistory={() => setHistory((v) => !v)}
        onSummarise={() => void actions.summarise()} rewrite={hasRecording ? { disabled: readOnly || !canAct || !canRewrite(rec.detail), onClick: () => void actions.rewriteSummary().then(rec.refresh) } : undefined} onPromote={(k) => void actions.promote(k)} onTrash={() => void actions.trash()} />
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {open.save === "conflict" && <NoteConflictBanner busy={actions.busy} onUseDisk={() => void open.reload()} onKeepMine={() => void open.keepMine()} />}
      {history && <NoteHistory noteId={note.id} refresh={note.etag} onRestore={actions.restoreVersion} onClose={() => setHistory(false)} />}
      {hasRecording && <RecordingHead rec={rec} player={player} readOnly={readOnly} hidden={privacy === true} />}
      <NotesEditor key={`${note.id}:${open.rev}`} markdown={open.body} editable={!readOnly} project={note.project} onChange={(body) => open.edit({ body })} onProblem={setProblem} />
      <NoteItems items={actionItems(open.body)} canMake={canAct} onMake={actions.makeTask} taskHref={taskHref} />
      <NoteDecisions items={decisionsOf(open.body)} canSave={canAct} onSave={actions.saveDecision} />
      {hasRecording && <RecordingText detail={rec.detail} player={player} />}
    </article>
  );
}
