import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { X } from "lucide-react";
import type { RecBrief, RecDetail } from "../../notes/notes.rec.types.ts";
import type { Note } from "../../notes/notes.types.ts";
import { MicButton } from "@/components/mic.button.tsx";
import type { NotesEditorHandle } from "@/components/notes.editor.entry.ts";
import { NotesEditor } from "@/components/notes.editor.tsx";
import { NotesToolbar } from "@/components/notes.toolbar.tsx";
import { lengthText, RecordingHead, RecordingPlayer, usePlayer, type RecordingState } from "@/components/recording.panel.tsx";
import { originalText, OriginalText, lineKey, partKey, saidOf, textRows, TextTools, useTextFind } from "@/components/recording.text.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { Z } from "@/lib/layers.ts";
import { appendTranscript } from "@/lib/mic.record.ts";
import type { OpenNote } from "@/lib/notes.open.use.ts";
import type { NoteAt } from "@/lib/notes.view.ts";
import { retryRecording } from "@/lib/rec.client.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

// What an open note shows under its title, on the Notes page and in the floating window: the player, the tabs, the text and what was really said.

const SAY = words(
  {
    /** The words for where the text stands. */
    save: { saved: "Saved", dirty: "Unsaved changes…", saving: "Saving…", conflict: "Not saved", error: "Not saved" },
    summary: "Summary", note: "Note", original: "Original text", originalFor: (length: string) => `Original text · ${length}`, tabs: "What to read",
    hidden: "Privacy mode is on: this note is read-only.", words: (n: number) => plural(n, "word"), slash: " · Press / for headings, lists and tables",
    notKept: (why: string) => `The original could not be kept. Your words are in the note. ${why}`, dismiss: "Dismiss", notSaved: (why: string) => `Your changes are not saved: ${why}`,
    fromNote: "From this note", title: "Title", untitled: "Untitled note",
  },
  {
    save: { saved: "Tersimpan", dirty: "Perubahan belum disimpan…", saving: "Menyimpan…", conflict: "Belum tersimpan", error: "Belum tersimpan" },
    summary: "Summary", note: "Note", original: "Original text", originalFor: (length) => `Original text · ${length}`, tabs: "Yang dibaca",
    hidden: "Mode privasi aktif: catatan ini hanya bisa dibaca.", words: (n) => `${fmtInt(n)} kata`, slash: " · Tekan / untuk judul, list, dan tabel",
    notKept: (why) => `Teks aslinya tidak bisa disimpan. Ucapan Anda ada di catatan. ${why}`, dismiss: "Tutup", notSaved: (why) => `Perubahan Anda belum tersimpan: ${why}`,
    fromNote: "Dari catatan ini", title: "Judul", untitled: "Catatan tanpa judul",
  },
);

export type NoteTab = "note" | "original";
/** The tab a note opens on: its text, or the original text of a recording that has no summary yet. While it still records there is nothing to read, so he can write. */
export function openingTab(recording: RecBrief | undefined, detail: RecDetail | null): NoteTab {
  const state = detail?.recording.state ?? recording?.state;
  if (!state || state === "recording" || state === "paused") return "note";
  return (detail ? detail.recording.summary.state === "done" : state === "ready") ? "note" : "original";
}

/** The tabs of a note; none for a note that was only typed. */
export function tabsOf(note: Pick<Note, "recording" | "kind" | "spoken">, seconds: number): { id: NoteTab; label: string }[] {
  const t = SAY();
  if (note.recording) return [{ id: "note", label: t.summary }, { id: "original", label: seconds > 0 ? t.originalFor(lengthText(seconds)) : t.original }];
  return note.kind === "voice" || note.spoken?.length ? [{ id: "note", label: t.note }, { id: "original", label: t.original }] : [];
}

/** Words in the text: what has a letter or a number in it. */
export const wordCount = (markdown: string): number => markdown.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

const TEXT_MIN_H = "40vh";
/** Under a recording the text takes the room it needs, so what follows it stays in sight. */
const SUMMARY_MIN_H = "6rem";
/** Focus here keeps the formatting tools: the text itself, and the tools with their link field. */
const WRITING = ".notes-prose, [data-note-tools]";
// The idle mic says its own name ("Talk") beside its icon, and its messages open under the row, not over the player.
const MIC = "flex-none [&_[role=status]]:top-full [&_[role=status]]:bottom-auto [&_[role=status]]:mt-1 [&_[role=status]]:mb-0 [&_button[aria-pressed]]:border [&_button[data-talk=idle]]:px-2 [&_button[data-talk=idle]]:text-sm [&_button[data-talk=idle]]:after:content-[attr(aria-label)]";

interface Props {
  open: OpenNote;
  note: Note;
  rec: RecordingState;
  /** Undefined until it is known; that counts as on. */
  privacy: boolean | undefined;
  onProblem: (message: string) => void;
  /** In the floating window, which scrolls by itself; on the page the row sticks under the top bar. */
  inPanel?: boolean;
  /** Beside the text when there is room, else below it: action items and decisions. */
  side?: ReactNode;
  /** Opens Original text at this line, and again whenever a new object comes: keep it stable between renders. */
  at?: NoteAt;
}

/** The body of the open note. Give it the note's id as `key`: tab, search and player belong to one note. */
export function NoteBody({ open, note, rec, privacy, onProblem, inPanel, side, at }: Props) {
  const id = useId();
  const readOnly = privacy !== false, hidden = privacy === true;
  const recorded = !!note.recording;
  const player = usePlayer(rec.detail);
  const spoken = readOnly ? undefined : note.spoken;
  const rows = useMemo(() => textRows(readOnly ? null : rec.detail, spoken), [readOnly, rec.detail, spoken]);
  const find = useTextFind(rows);

  const tabs = tabsOf(note, rec.detail?.seconds ?? note.recording?.seconds ?? 0);
  const [picked, setPicked] = useState<NoteTab | null>(at === undefined ? null : "original");
  // The line Original text goes to as soon as it is there; null once it went.
  const [goTo, setGoTo] = useState(at === undefined ? null : lineKey(at.line));
  const [opened, setOpened] = useState(at);
  if (opened !== at) {
    setOpened(at);
    if (at !== undefined) { setPicked("original"); setGoTo(lineKey(at.line)); }
  }
  const sources = rec.detail?.recording.summary.sources;
  const said = useMemo(() => saidOf(rows, sources), [rows, sources]);
  const drafts = useRef(new Map<string, string>());
  const opening = hidden ? "note" : openingTab(note.recording, rec.detail);
  // Once the original text is on screen it stays, also when the summary lands: nobody loses the line he reads.
  useEffect(() => { if (opening === "original") setPicked((t) => t ?? "original"); }, [opening]);
  const tab: NoteTab = tabs.length ? picked ?? opening : "note";

  const [handle, setHandle] = useState<NotesEditorHandle | null>(null);
  const [, redraw] = useState(0);
  const [writing, setWriting] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [notKept, setNotKept] = useState<string | null>(null);
  const heard = (text: string) => {
    const spokenText = text.trim();
    if (!spokenText) return;
    if (handle) handle.insertText(spokenText); else open.edit({ body: appendTranscript(open.body, spokenText) }); // the editor is loading: it starts with this text
    setNotKept(null);
    open.keepSpoken(spokenText).catch((e: unknown) => setNotKept(whyFailed(e)));
  };

  const surface = inPanel ? "top-0 -mx-3 bg-popover px-3" : "top-12 -mx-1 bg-background px-1";
  const saved = open.save === "saved";
  const t = SAY();
  return (
    <div ref={box} data-rec-note={recorded ? note.id : undefined /* where the floating recorder glides to at Stop */} className="@container/note flex min-w-0 flex-col gap-3" style={{ "--note-min-h": recorded ? SUMMARY_MIN_H : TEXT_MIN_H } as CSSProperties}
      onFocus={(e) => { if (e.target.closest(WRITING)) { setWriting(true); if (tab === "note") setPicked("note"); } }}
      // The next frame tells where focus went; it stays put when only the browser window lost it (the picture chooser).
      onBlur={() => requestAnimationFrame(() => { const el = document.activeElement; if (!(el?.closest(WRITING) && box.current?.contains(el))) setWriting(false); })}>
      {recorded && !(hidden && tab === "original") && <RecordingHead rec={rec} id={note.id} readOnly={readOnly} hidden={hidden} />}
      <div className={cn("sticky flex flex-col", Z.raised, surface)}>
        {recorded && player.tracks.length > 0 && <div className="pt-1 pb-1.5"><RecordingPlayer p={player} /></div>}
        {player.error && <p role="alert" className="pb-1 text-sm break-words text-tone-danger-fg">{player.error}</p>}
        <Tabs items={tabs} value={tab} onChange={setPicked} label={t.tabs}idBase={id} />
        <div className={cn("relative flex h-12 min-w-0 items-center gap-2 border-b sm:h-11", !tabs.length && "border-t")}>
          {tab === "original" && !hidden
            ? <TextTools find={find} text={() => originalText(readOnly ? null : rec.detail, spoken)} title={open.title} />
            : writing && !readOnly
              ? <div data-note-tools className="flex min-w-0 flex-1 items-center"><NotesToolbar handle={handle} disabled={readOnly} /></div>
              : <p className="min-w-0 flex-1 truncate pl-1 text-meta text-muted-foreground">
                  {hidden ? t.hidden : <><span className="tabular-nums">{t.words(wordCount(open.body))}</span>{!readOnly && <span className="hidden @md/note:inline">{t.slash}</span>}</>}
                </p>}
          <p role="status" aria-live="polite" title={open.saveError ?? open.away ?? undefined}
            className={cn("text-meta", open.away ? "min-w-0 truncate" : "flex-none", saved ? "text-muted-foreground" : open.save === "conflict" || open.save === "error" ? "font-medium text-tone-danger-fg" : "text-fg-subtle", saved && !open.away && (writing || tab === "original") && "sr-only @3xl/note:not-sr-only")}>{open.away ?? t.save[open.save]}</p>
          {!readOnly && <fieldset disabled={open.unread} className={cn(MIC, (writing || tab === "original") && "@max-3xl/note:[&_button[data-talk=idle]]:after:hidden")}><MicButton onText={heard} /></fieldset>}
        </div>
        {notKept !== null && (
          <div role="alert" className="flex items-start gap-2 border-b py-1.5 pl-1 text-sm text-tone-danger-fg">
            <span className="min-w-0 flex-1">{t.notKept(notKept)}</span>
            <button type="button" aria-label={t.dismiss} onClick={() => setNotKept(null)} className="focus-ring inline-flex size-6 flex-none items-center justify-center rounded-sm hover:bg-accent max-sm:size-11"><X aria-hidden className="size-3.5" /></button>
          </div>
        )}
      </div>
      {open.save === "error" && open.saveError && <p role="alert" className="text-sm break-words text-tone-danger-fg">{t.notSaved(open.saveError)}</p>}
      {/* The text stays mounted behind the other tab: its undo history and a running mic go on. */}
      <div {...(tabs.length ? { role: "tabpanel", id: `${id}-panel-note`, "aria-labelledby": `${id}-tab-note` } : {})} hidden={tab !== "note"}
        className={cn(tab === "note" && "grid min-w-0 gap-6", side && "@3xl/note:grid-cols-[minmax(0,1fr)_17rem]")}>
        <NotesEditor key={open.rev} markdown={open.body} editable={!readOnly && !open.unread} project={note.project} onChange={(body) => open.edit({ body })} onProblem={onProblem} onHandle={setHandle} onTransaction={() => redraw((n) => n + 1)}
          said={said} onSaid={(n) => { setPicked("original"); setGoTo(partKey(n)); }} />
        {side && <aside aria-label={t.fromNote}className="flex min-w-0 flex-col gap-3 @3xl/note:[&_li:has(>svg)]:items-start @3xl/note:[&_li>svg]:mt-0.5 @3xl/note:[&_li:has(>svg)>:last-child]:ml-6 @3xl/note:[&_li>span]:basis-[calc(100%-1.5rem)]">{side}</aside>}
      </div>
      {tabs.length > 0 && <div role="tabpanel" id={`${id}-panel-original`} aria-labelledby={`${id}-tab-original`} hidden={tab !== "original"}>
        {tab === "original" && <OriginalText detail={readOnly ? null : rec.detail} error={rec.error} recorded={recorded} spoken={spoken} rows={rows} player={player} find={find} hidden={hidden} readOnly={readOnly} busy={rec.busy}
          onRetry={() => rec.act(() => retryRecording(note.id, { what: "text" }))} onFix={readOnly ? undefined : rec.fix} drafts={drafts.current} goTo={goTo} onArrived={() => setGoTo(null)} />}
      </div>}
    </div>
  );
}

/** The note's title. A text area only so that a long title wraps; a title has no line breaks. */
export function NoteTitle({ open, readOnly, className }: { open: OpenNote; readOnly: boolean; className?: string }) {
  return (
    <textarea rows={1} value={open.title} readOnly={readOnly || open.unread} onChange={(e) => open.edit({ title: e.target.value.replace(/\s*\n\s*/g, " ") })} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
      aria-label={SAY().title} placeholder={SAY().untitled}maxLength={200}
      className={cn("field-sizing-content w-full min-w-0 resize-none border-0 bg-transparent font-semibold outline-hidden placeholder:text-muted-foreground", className)} />
  );
}
