import { useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { NotesEditorHandle, SaidMark, SlashView } from "@/components/notes.editor.entry.ts";
import { SlashMenu } from "@/components/notes.slash.menu.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadNotesEditor } from "@/lib/notes.load.ts";
import { uploadNoteImage } from "@/lib/notes.client.ts";
import { slashItems, stepSlash } from "@/lib/notes.slash.ts";
import { imageWords } from "@/lib/notes.image.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

const SAY = words(
  { placeholder: "Write, or press / for headings, lists, tables and images", text: "Note text", task: (text: string) => `Task item checkbox for ${text || "empty task item"}`, retry: "Try again", loading: "Loading the editor" },
  { placeholder: "Tulis, atau tekan / untuk judul, daftar, tabel, dan gambar", text: "Isi catatan", task: (text) => `Kotak centang: ${text || "butir kosong"}`, retry: "Coba lagi", loading: "Memuat editor" },
);

interface Props {
  /** The note's text when it opened; the editor owns the text after that. Change the `key` to load other text. */
  markdown: string;
  editable: boolean;
  /** The note's project folder (workspace root id or `_global`): where pasted pictures are saved. */
  project: string | undefined;
  onChange: (markdown: string) => void;
  onProblem: (message: string) => void;
  /** The running editor for the tools above the text; null while there is none. */
  onHandle: (handle: NotesEditorHandle | null) => void;
  /** The selection or formatting changed: the tools redraw. */
  onTransaction: () => void;
  /** Where bullets of the text were said, shown as a time behind each; `onSaid` gets the segment of the one that is clicked. */
  said: readonly SaidMark[];
  onSaid: (n: number) => void;
}

/** The text and the "/" menu of one note; its tools are drawn above it (notes.body.tsx). The editor itself loads on demand (lib/notes.load.ts). */
export function NotesEditor({ markdown, editable, project, onChange, onProblem, onHandle, onTransaction, said, onSaid }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [handle, setHandle] = useState<NotesEditorHandle | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [slash, setSlash] = useState<{ view: SlashView; index: number } | null>(null);
  // The editor is created once per mount, so what it calls back into is read from here, current at call time.
  const live = useRef({ markdown, onChange, onProblem, onHandle, onTransaction, onSaid, project, slash });
  live.current = { markdown, onChange, onProblem, onHandle, onTransaction, onSaid, project, slash };

  useEffect(() => {
    let alive = true;
    let made: NotesEditorHandle | null = null;
    setFailure(null);
    loadNotesEditor().then((m) => {
      if (!alive || !host.current) return;
      made = m.createNotesEditor({
        element: host.current, markdown: live.current.markdown, editable, placeholder: SAY().placeholder, labels: { text: SAY().text, task: SAY().task, slash: slashItems(), image: imageWords() },
        onChange: (md) => live.current.onChange(md),
        onTransaction: () => live.current.onTransaction(),
        onSaid: (n) => live.current.onSaid(n),
        upload: (f) => uploadNoteImage(f, live.current.project),
        onProblem: (msg) => live.current.onProblem(msg),
        slash: {
          open: (view) => setSlash({ view, index: 0 }),
          update: (view) => setSlash((s) => ({ view, index: Math.min(s?.index ?? 0, Math.max(view.items.length - 1, 0)) })),
          close: () => setSlash(null),
          key: (key) => {
            const s = live.current.slash;
            if (!s) return false;
            if (key === "ArrowDown" || key === "ArrowUp") { setSlash({ ...s, index: stepSlash(s.index, key, s.view.items.length) }); return true; }
            const item = s.view.items[s.index];
            if ((key === "Enter" || key === "Tab") && item) { s.view.pick(item); return true; }
            return false;
          },
        },
      });
      setHandle(made);
      live.current.onHandle(made);
    }, (e: unknown) => alive && setFailure(whyFailed(e)));
    return () => { alive = false; made?.destroy(); setHandle(null); live.current.onHandle(null); setSlash(null); };
    // The text is read once, when the editor starts; a different note remounts this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  useEffect(() => { handle?.setEditable(editable); }, [handle, editable]);
  useEffect(() => { handle?.setSaid(said); }, [handle, said]);

  return (
    <div className="flex min-h-0 flex-col gap-3">
      {failure && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
          <span className="min-w-0 flex-1">{failure}</span>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>{SAY().retry}</Button>
        </div>
      )}
      {!handle && !failure && <Skeleton label={SAY().loading} className="h-40 w-full" />}
      <div ref={host} className="min-w-0" data-testid="notes-editor" />
      {slash && <SlashMenu view={slash.view} index={slash.index} onHover={(i) => setSlash({ ...slash, index: i })} />}
    </div>
  );
}
