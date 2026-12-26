import { useCallback, useEffect, useRef, useState } from "react";
import { Toast } from "@/components/toaster.tsx";
import { Pin, Quote } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { NoteAuthorLine } from "@/components/notes.author.tsx";
import { NoteBody, NoteTitle } from "@/components/notes.body.tsx";
import { NoteConflictBanner } from "@/components/notes.conflict.tsx";
import { useRecording } from "@/components/recording.panel.tsx";
import { toComposer } from "@/components/selection.toolbar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { introOf, quoteForChat, SEND_MAX_CHARS } from "@/lib/notes.float.ts";
import { useOpenNote, type NoteDraft } from "@/lib/notes.open.use.ts";
import type { NoteAt } from "@/lib/notes.view.ts";
import { usePrivacy } from "@/lib/privacy.ts";

const SAID_MS = 2500;
const SHORTENED_TOAST_MS = 4000;

const SAY = words(
  {
    reread: (why: string) => `Could not read the note again: ${why}`, loading: "Loading the note", quoted: "Quoted in the chat box", noChat: "Open a chat to send it to",
    note: (title: string) => `Note: ${title}`, pinned: "Pinned", pin: "Pin", send: "Send to chat", shortened: (max: number) => `Note shortened to ${max} characters for the chat.`,
    fresh: "A new note. It is stored from the first letter.", tryAgain: "Try again",
  },
  {
    reread: (why) => `Catatan tidak bisa dibaca lagi: ${why}`, loading: "Memuat catatan", quoted: "Sudah dikutip di kotak pesan", noChat: "Buka chat untuk mengirim catatan ini",
    note: (title) => `Catatan: ${title}`, pinned: "Disematkan", pin: "Sematkan", send: "Kirim ke chat", shortened: (max) => `Catatan dipendekkan menjadi ${fmtInt(max)} karakter untuk chat.`,
    fresh: "Catatan baru. Disimpan sejak huruf pertama.", tryAgain: "Coba lagi",
  },
);

interface Props {
  /** The note, or null for the new one in `draft`. */
  id: string | null;
  draft?: NoteDraft;
  /** Opens it at this line of its original text. */
  at?: NoteAt;
  onTitle: (title: string | null) => void;
}

/** One note inside the floating panel: Pin, Send to chat, the title, and the same body as on the Notes page. Edits save on their own; privacy mode makes it read-only. */
export function FloatNote({ id, draft, at, onTitle }: Props) {
  const open = useOpenNote(id, draft);
  const privacy = usePrivacy();
  const readOnly = privacy !== false;
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [shortened, setShortened] = useState(false);
  const closeShortened = useCallback(() => setShortened(false), []);
  const seen = useRef(privacy);
  // Privacy mode serves the note masked: read it again when it flips so a masked text is never what gets saved.
  useEffect(() => { if (seen.current !== undefined && privacy !== undefined && seen.current !== privacy) void open.reload().catch((e) => setProblem(SAY().reread(e instanceof Error ? e.message : String(e)))); seen.current = privacy; }, [privacy]);
  useEffect(() => { if (!said) return; const t = setTimeout(() => setSaid(null), SAID_MS); return () => clearTimeout(t); }, [said]);
  const { note } = open;
  const rec = useRecording(note?.recording && !readOnly ? note.id : null, open); // nothing of a recording is fetched in privacy mode
  const loaded = !!note;
  // The panel header shows this note's title once it has loaded, and follows edits to it.
  useEffect(() => { onTitle(loaded ? open.title : null); }, [loaded, open.title, onTitle]);
  const t = SAY();
  if (open.loadError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-3 text-sm text-tone-danger-fg">
        <p>{open.loadError}</p>
        {!open.loadGone && open.retry && <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={open.retry}>{t.tryAgain}</Button>}
      </div>
    );
  }
  if (!note) return <div className="flex flex-col gap-3 p-3"><Skeleton label={t.loading} className="h-8" /><Skeleton label={t.loading} className="h-40" /></div>;
  const send = () => {
    const { text, truncated } = quoteForChat(open.title, open.body);
    const sent = toComposer(text, introOf(note));
    setSaid(sent ? t.quoted : t.noChat);
    setShortened(sent && truncated);
  };
  return (
    // The padding is inside the scroll box: a sticky row stops at the padding of the box it scrolls in, and text would show above it.
    <div className="min-h-0 flex-1 overflow-y-auto"><article aria-label={t.note(open.title)} className="flex min-w-0 flex-col gap-2 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="outline" disabled={readOnly || open.unread || !note.id} aria-pressed={note.pinned} onClick={() => open.edit({ pinned: !note.pinned })}><Pin aria-hidden className={note.pinned ? "fill-current" : ""} />{note.pinned ? t.pinned : t.pin}</Button>
        <Button size="sm" variant="outline" onClick={send}><Quote aria-hidden />{t.send}</Button>
        <p role="status" aria-live="polite" className="ml-auto text-meta text-muted-foreground">{said}</p>
      </div>
      {shortened && <Toast tone="info" autoDismissMs={SHORTENED_TOAST_MS} onClose={closeShortened}>{t.shortened(SEND_MAX_CHARS)}</Toast>}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {open.save === "conflict" && <NoteConflictBanner busy={false} onUseDisk={() => void open.reload()} onKeepMine={() => void open.keepMine()} />}
      <NoteTitle open={open} readOnly={readOnly} className="text-title" />
      <p className="text-meta text-muted-foreground">{note.id ? <NoteAuthorLine note={note} now={Date.now()} /> : t.fresh}</p>
      <NoteBody key={id ?? "draft" /* the same editor before and after the first letter stores it */} open={open} note={note} rec={rec} privacy={privacy} onProblem={setProblem} inPanel at={at} />
    </article></div>
  );
}
