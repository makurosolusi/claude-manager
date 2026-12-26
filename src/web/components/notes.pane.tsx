import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Mic, Plus, X } from "lucide-react";
import { decisionsOf } from "../../notes/notes.parse.ts";
import { NoteActions } from "@/components/notes.actions.tsx";
import { editedByOther, NoteAuthorLine } from "@/components/notes.author.tsx";
import { useNow } from "@/lib/now.ts";
import { stampOf, stampText } from "@/lib/stamp.ts";
import { NoteBody, NoteTitle } from "@/components/notes.body.tsx";
import { NoteConflictBanner } from "@/components/notes.conflict.tsx";
import { NoteDecisions } from "@/components/notes.decisions.tsx";
import { NoteHistory } from "@/components/notes.history.tsx";
import { NoteItems } from "@/components/notes.items.tsx";
import { canRewrite, DeleteAudioDialog, hasAudio, lengthText, useRecording } from "@/components/recording.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { useNoteActions } from "@/lib/notes.actions.use.ts";
import type { OpenNote } from "@/lib/notes.open.use.ts";
import { actionItems, parseTags, timesTitle, type NoteAt } from "@/lib/notes.view.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { currentLang, words } from "../../lang/lang.ts";

const SAID_MS = 2500;

interface Props {
  open: OpenNote;
  actions: ReturnType<typeof useNoteActions>;
  taskHref: (no: number) => string;
  onBack: () => void;
  /** Opens Original text at this line: NoteBody's `at`. */
  at?: NoteAt;
}

const SAY = words(
  {
    today: "Today", yesterday: "Yesterday", tags: "Tags", remove: (tag: string) => `Remove #${tag}`, tag: "Tag", placeholder: "work, ideas", addTags: "Add tags",
    notRead: (why: string) => `Could not read the note again: ${why}`, loading: "Loading the note", tryAgain: "Try again", copied: "Link copied.", notCopied: (why: string) => `Could not copy the link: ${why}`,
    note: (title: string) => `Note: ${title}`, all: "All notes",
  },
  {
    today: "Hari ini", yesterday: "Kemarin", tags: "Tag", remove: (tag) => `Buang #${tag}`, tag: "Tag", placeholder: "kerja, ide", addTags: "Tambah tag",
    notRead: (why) => `Catatan tidak bisa dibaca ulang: ${why}`, loading: "Memuat catatan", tryAgain: "Coba lagi", copied: "Link disalin.", notCopied: (why) => `Link tidak bisa disalin: ${why}`,
    note: (title) => `Catatan: ${title}`, all: "Semua catatan",
  },
);

/** "Today 14:02","Yesterday 09:15", "22 Dec 09:15", or with the year when it is another one; the clock as in the list. */
export function dayAndTime(iso: string, now: number): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  const today = new Date(now), yesterday = new Date(now);
  yesterday.setDate(today.getDate() - 1);
  const locale = currentLang() === "id" ? "id-ID" : undefined;
  const day = t.toDateString() === today.toDateString() ? SAY().today : t.toDateString() === yesterday.toDateString() ? SAY().yesterday
    : t.toLocaleDateString(locale, { day: "numeric", month: "short", year: t.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  return `${day} ${t.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}`;
}

/** A small chip on a phone still takes a finger: the touch area is 44 px high, the chip is not. */
const TOUCH = "max-sm:relative max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2";
/** The tags as chips, each with its ×, and a field that adds more. */
export function NoteTags({ tags, readOnly, onChange }: { tags: readonly string[]; readOnly: boolean; onChange: (tags: string[]) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const add = () => { const next = parseTags([...tags, draft ?? ""].join(" ")); setDraft(null); if (next.length !== tags.length) onChange(next); };
  const say = SAY();
  return (
    <span role="group" aria-label={say.tags}className="inline-flex min-w-0 flex-wrap items-center gap-1">
      {tags.map((t) => (
        <span key={t} className="inline-flex max-w-40 min-w-0 items-center rounded-full bg-muted pl-2 text-meta text-foreground">
          <span className={readOnly ? "truncate py-0.5 pr-2" : "truncate py-0.5"}>#{t}</span>
          {!readOnly && <button type="button" aria-label={say.remove(t)} title={say.remove(t)}onClick={() => onChange(tags.filter((x) => x !== t))} className={cn("focus-ring inline-flex size-5 flex-none items-center justify-center rounded-full text-muted-foreground hover:text-foreground max-sm:h-7 max-sm:w-8", TOUCH)}><X aria-hidden className="size-3" /></button>}
        </span>
      ))}
      {!readOnly && (draft === null
        ? <button type="button" onClick={() => setDraft("")} className={cn("focus-ring inline-flex h-5 items-center gap-0.5 rounded-full border border-dashed px-2 text-meta text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:h-7 max-sm:px-3", TOUCH)}><Plus aria-hidden className="size-3" />{say.tag}</button>
        : <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={add} placeholder={say.placeholder} aria-label={say.addTags}
            onKeyDown={(e) => { if (e.key === "Enter") add(); else if (e.key === "Escape") { e.stopPropagation(); setDraft(null); } }}
            className="focus-ring h-6 w-32 rounded-full border bg-transparent px-2 text-meta text-foreground max-sm:h-touch max-sm:text-base" />)}
    </span>
  );
}

/** The open note: title and actions, its facts and tags, then the body (notes.body.tsx) with action items and decisions beside it. */
export function NotesPane({ open, actions, taskHref, onBack, at }: Props) {
  const { note } = open;
  const [history, setHistory] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const now = useNow();
  // Privacy mode serves the note masked: read-only while it is on (unknown counts as on), and read again when it flips so a masked text is never what gets saved.
  const privacy = usePrivacy();
  const readOnly = privacy !== false;
  const seen = useRef(privacy);
  useEffect(() => { if (seen.current !== undefined && privacy !== undefined && seen.current !== privacy) void open.reload().catch((e) => setProblem(SAY().notRead(e instanceof Error ? e.message : String(e)))); seen.current = privacy; }, [privacy]);
  useEffect(() => { setHistory(false); setProblem(null); setAsking(false); }, [note?.id]);
  useEffect(() => { if (!said) return; const t = setTimeout(() => setSaid(null), SAID_MS); return () => clearTimeout(t); }, [said]);
  const hasRecording = !!note?.recording;
  const rec = useRecording(hasRecording && !readOnly ? note.id : null, open); // privacy mode also takes away what was already read, and stops the player
  const t = SAY();
  if (open.loadError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm text-tone-danger-fg">
        <p>{open.loadError}</p>
        {!open.loadGone && open.retry && <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={open.retry}>{t.tryAgain}</Button>}
      </div>
    );
  }
  if (!note) return open.loading ? <div className="flex flex-col gap-3"><Skeleton label={t.loading} className="h-9" /><Skeleton label={t.loading} className="h-64" /></div> : null;
  const canAct = open.save !== "conflict" && !open.unread; // an action saves the pending edits first; it cannot while a conflict waits for a choice, or on an old copy
  const copyLink = () => navigator.clipboard.writeText(`${location.origin}${location.pathname}${hashHref("/notes", { id: note.id })}`).then(() => setSaid(SAY().copied), (e: unknown) => setProblem(SAY().notCopied(whyFailed(e))));
  const items = actionItems(open.body), decisions = decisionsOf(open.body);
  const seconds = rec.detail?.seconds ?? note.recording?.seconds ?? 0;
  return (
    <article className="flex min-w-0 flex-col gap-3" aria-label={t.note(open.title)}>
      <header className="flex min-w-0 flex-col gap-1.5">
        {/* On a phone "All notes" and the actions share the first row and the title follows under them. */}
        <div className="flex min-w-0 items-start gap-2 max-md:flex-wrap">
          <Button size="sm" variant="ghost" className="-ml-2 md:hidden" onClick={onBack}><ArrowLeft aria-hidden />{t.all}</Button>
          <NoteTitle open={open} readOnly={readOnly} className="text-2xl leading-8 tracking-tight max-md:order-last max-md:text-title md:flex-1" />
          <div className="ml-auto flex-none">
            <NoteActions pinned={note.pinned} historyOpen={history} busy={actions.busy || !!open.unread} onPin={() => void actions.pin()} onHistory={() => setHistory((v) => !v)}
              onSummarise={() => void actions.summarise()} rewrite={hasRecording ? { disabled: readOnly || !canAct || !canRewrite(rec.detail), onClick: () => void actions.rewriteSummary().then(rec.refresh) } : undefined}
              onCopyLink={() => void copyLink()} onPromote={(k) => void actions.promote(k)} deleteAudio={hasAudio(rec.detail) ? { disabled: readOnly || rec.busy, onClick: () => setAsking(true) } : undefined} onTrash={() => void actions.trash()} />
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-meta text-muted-foreground">
          {/* "Edited by …" beside it already says how long ago. */}
          <time dateTime={note.updated} title={timesTitle(note)}>{stampText({ when: dayAndTime(note.updated, now), age: editedByOther(note) ? null : stampOf(note.updated, now)?.age ?? null })}</time>
          {hasRecording && seconds > 0 && <span className="inline-flex items-center gap-1 tabular-nums"><Mic aria-hidden className="size-3" />{lengthText(seconds)}</span>}
          <NoteAuthorLine note={note} now={Date.now()} />
          <fieldset disabled={open.unread} className="contents"><NoteTags key={note.id} tags={note.tags} readOnly={readOnly} onChange={(tags) => open.edit({ tags })} /></fieldset>
          <span role="status" className="text-foreground">{said}</span>
        </div>
      </header>
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {open.save === "conflict" && <NoteConflictBanner busy={actions.busy} onUseDisk={() => void open.reload()} onKeepMine={() => void open.keepMine()} />}
      {history && <NoteHistory noteId={note.id} refresh={note.etag} onRestore={actions.restoreVersion} onClose={() => setHistory(false)} />}
      <NoteBody key={note.id} open={open} note={note} rec={rec} privacy={privacy} onProblem={setProblem} at={at}
        side={items.length || decisions.length ? <>
          <NoteItems items={items} canMake={canAct} onMake={actions.makeTask} onMakeAll={actions.makeAllTasks} taskHref={taskHref} />
          <NoteDecisions items={decisions} canSave={canAct} onSave={actions.saveDecision} />
        </> : undefined} />
      <DeleteAudioDialog rec={rec} open={asking} onClose={() => setAsking(false)} />
    </article>
  );
}
