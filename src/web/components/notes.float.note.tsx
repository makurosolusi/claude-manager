import { useCallback, useEffect, useRef, useState } from "react";
import { Toast } from "@/components/toaster.tsx";
import { Pin, Quote } from "lucide-react";
import { NoteAuthorLine } from "@/components/notes.author.tsx";
import { NotesEditor } from "@/components/notes.editor.tsx";
import { SAVE_TEXT } from "@/components/notes.pane.tsx";
import { toComposer } from "@/components/selection.toolbar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { introOf, quoteForChat, SEND_MAX_CHARS } from "@/lib/notes.float.ts";
import { useOpenNote } from "@/lib/notes.open.use.ts";
import { usePrivacy } from "@/lib/privacy.ts";

const SAID_MS = 2500;
const SHORTENED_TOAST_MS = 4000;

/** One note inside the floating panel: title, the TipTap editor, Pin and Send to chat. Edits save on their own; privacy mode makes it read-only. */
export function FloatNote({ id, onTitle }: { id: string; onTitle: (title: string | null) => void }) {
  const open = useOpenNote(id);
  const privacy = usePrivacy();
  const readOnly = privacy !== false;
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [shortened, setShortened] = useState(false);
  const closeShortened = useCallback(() => setShortened(false), []);
  const seen = useRef(privacy);
  // Privacy mode serves the note masked: read it again when it flips so a masked text is never what gets saved.
  useEffect(() => { if (seen.current !== undefined && privacy !== undefined && seen.current !== privacy) void open.reload().catch((e) => setProblem(`Could not read the note again: ${e instanceof Error ? e.message : String(e)}`)); seen.current = privacy; }, [privacy]);
  useEffect(() => { if (!said) return; const t = setTimeout(() => setSaid(null), SAID_MS); return () => clearTimeout(t); }, [said]);
  const { note } = open;
  const loaded = !!note;
  // The panel header shows this note's title once it has loaded, and follows edits to it.
  useEffect(() => { onTitle(loaded ? open.title : null); }, [loaded, open.title, onTitle]);
  if (open.loadError) return <p role="alert" className="p-3 text-sm text-tone-danger-fg">{open.loadError}</p>;
  if (!note) return <div className="flex flex-col gap-3 p-3"><Skeleton label="Loading the note" className="h-8" /><Skeleton label="Loading the note" className="h-40" /></div>;
  const send = () => {
    const { text, truncated } = quoteForChat(open.title, open.body);
    const sent = toComposer(text, introOf(note));
    setSaid(sent ? "Quoted in the chat box" : "Open a chat to send it to");
    setShortened(sent && truncated);
  };
  return (
    <article aria-label={`Note: ${open.title}`} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" disabled={readOnly} aria-pressed={note.pinned} onClick={() => open.edit({ pinned: !note.pinned })}><Pin aria-hidden className={note.pinned ? "fill-current" : ""} />{note.pinned ? "Pinned" : "Pin"}</Button>
        <Button size="sm" variant="outline" onClick={send}><Quote aria-hidden />Send to chat</Button>
        <p role="status" aria-live="polite" className="ml-auto text-meta text-muted-foreground">{said ?? `${SAVE_TEXT[open.save]}${open.saveError ? `: ${open.saveError}` : ""}`}</p>
      </div>
      {shortened && <Toast tone="info" autoDismissMs={SHORTENED_TOAST_MS} onClose={closeShortened}>Note shortened to {SEND_MAX_CHARS} characters for the chat.</Toast>}
      {readOnly && <p className="text-meta text-muted-foreground">Privacy mode is on: this note is read-only.</p>}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      <Input value={open.title} readOnly={readOnly} onChange={(e) => open.edit({ title: e.target.value })} aria-label="Title" placeholder="Untitled note" maxLength={200}
        className="h-auto border-0 bg-transparent px-0 text-title font-semibold shadow-none focus-visible:ring-0 dark:bg-transparent md:text-title" />
      <p className="text-meta text-muted-foreground"><NoteAuthorLine note={note} now={Date.now()} /></p>
      <NotesEditor key={`${note.id}:${open.rev}`} markdown={open.body} editable={!readOnly} project={note.project} onChange={(body) => open.edit({ body })} onProblem={setProblem} />
    </article>
  );
}
