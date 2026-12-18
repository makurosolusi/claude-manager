import { useEffect, useRef, useState } from "react";
import type { NotesEditorHandle, SlashView } from "@/components/notes.editor.entry.ts";
import { NotesToolbar } from "@/components/notes.toolbar.tsx";
import { SlashMenu } from "@/components/notes.slash.menu.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadNotesEditor } from "@/lib/notes.load.ts";
import { uploadNoteImage } from "@/lib/notes.client.ts";
import { stepSlash } from "@/lib/notes.slash.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

interface Props {
  /** The note's text when it opened; the editor owns the text after that. Change the `key` to load other text. */
  markdown: string;
  editable: boolean;
  /** The note's project folder (workspace root id or `_global`): where pasted pictures are saved. */
  project: string | undefined;
  onChange: (markdown: string) => void;
  onProblem: (message: string) => void;
}

/** The toolbar, the text and the "/" menu of one note. The editor itself loads on demand (lib/notes.load.ts). */
export function NotesEditor({ markdown, editable, project, onChange, onProblem }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [handle, setHandle] = useState<NotesEditorHandle | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tick, setTick] = useState(0);
  const [slash, setSlash] = useState<{ view: SlashView; index: number } | null>(null);
  // The editor is created once per mount, so what it calls back into is read from here, current at call time.
  const live = useRef({ onChange, onProblem, project, slash });
  live.current = { onChange, onProblem, project, slash };

  useEffect(() => {
    let alive = true;
    let made: NotesEditorHandle | null = null;
    setFailure(null);
    loadNotesEditor().then((m) => {
      if (!alive || !host.current) return;
      made = m.createNotesEditor({
        element: host.current, markdown, editable, placeholder: "Write, or press / for headings, lists, tables and images",
        onChange: (md) => live.current.onChange(md),
        onTransaction: () => setTick((n) => n + 1),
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
    }, (e: unknown) => alive && setFailure(whyFailed(e)));
    return () => { alive = false; made?.destroy(); setHandle(null); setSlash(null); };
    // The text is read once, when the editor starts; a different note remounts this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  useEffect(() => { handle?.setEditable(editable); }, [handle, editable]);

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <NotesToolbar handle={handle} disabled={!editable} tick={tick} />
      {failure && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
          <span className="min-w-0 flex-1">{failure}</span>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </div>
      )}
      {!handle && !failure && <Skeleton label="Loading the editor" className="h-40 w-full" />}
      <div ref={host} className="min-w-0" data-testid="notes-editor" />
      {slash && <SlashMenu view={slash.view} index={slash.index} onHover={(i) => setSlash({ ...slash, index: i })} />}
    </div>
  );
}
