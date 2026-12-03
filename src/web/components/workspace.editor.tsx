import { useEffect, useRef, useState, type ReactNode } from "react";
import { AtSign, Download, FileQuestion, LoaderCircle, Save, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { UNTRACKED_SAVE_NOTE } from "@/lib/workspace.changes.ts";
import { baseName, downloadFile, fetchRaw, FilesError, IMAGE_EXT, readText, saveText, whyFailed } from "@/lib/workspace.files.ts";
import { loadMonaco } from "@/lib/workspace.monaco.load.ts";
import type { EditorHandle } from "@/components/workspace.monaco.ts";

type Loaded =
  | { kind: "text"; text: string; etag: string }
  | { kind: "image"; url: string }
  | { kind: "message"; icon: "unknown" | "warn"; title: string; body: string };

/** Loads one project file the way the editor shows it: text, an image preview, or a reason it cannot be opened here. */
function useFile(root: string, path: string, tick: number): Loaded | undefined {
  const [file, setFile] = useState<Loaded>();
  useEffect(() => {
    let alive = true;
    let url: string | undefined;
    setFile(undefined);
    if (!path) return;
    const show = (l: Loaded) => { if (alive) setFile(l); };
    (IMAGE_EXT.test(path)
      ? fetchRaw(root, path).then((b) => { url = URL.createObjectURL(b); show({ kind: "image", url }); })
      : readText(root, path).then((f) => show({ kind: "text", text: f.text, etag: f.etag }))
    ).catch((e: unknown) => {
      if (e instanceof FilesError && e.code === "binary") show({ kind: "message", icon: "unknown", title: "This file can't be shown as text", body: "It isn't a text file. You can download it instead." });
      else if (e instanceof FilesError && e.code === "too-large") show({ kind: "message", icon: "unknown", title: "This file is too large to edit here", body: "Files over 2 MB can only be downloaded." });
      else if (e instanceof FilesError && e.status === 404) show({ kind: "message", icon: "warn", title: "This file no longer exists", body: "It may have been moved or deleted." });
      else show({ kind: "message", icon: "warn", title: "This file could not be opened", body: whyFailed(e) });
    });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [root, path, tick]);
  return file;
}

function Banner({ tone, children, actions }: { tone: "warning" | "danger" | "info"; children: ReactNode; actions?: ReactNode }) {
  const cls = { warning: "border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg", danger: "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg", info: "border-tone-info-border bg-tone-info-bg text-tone-info-fg" }[tone];
  return (
    <div role={tone === "info" ? "status" : "alert"} className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2 text-sm ${cls}`}>
      <span className="min-w-0 flex-[1_1_100%] [overflow-wrap:anywhere]">{children}</span>
      {actions}
    </div>
  );
}

interface TextProps { root: string; path: string; initial: { text: string; etag: string }; onDirty: (dirty: boolean) => void; onReload: () => void; actions: ReactNode; note: string | null }

/** Monaco on one text file: dirty dot, Save and Cmd/Ctrl+S, and the "changed since you opened it" Reload / Overwrite choice. */
function TextEditor({ root, path, initial, onDirty, onReload, actions, note }: TextProps) {
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<EditorHandle | null>(null);
  const etag = useRef(initial.etag);
  const saved = useRef(initial.text);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [untracked, setUntracked] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const save = async (match: string) => {
    const h = handle.current;
    if (!h || saving) return;
    const text = h.getValue();
    setSaving(true);
    setError(null);
    try {
      const r = await saveText(root, path, text, match);
      etag.current = r.etag;
      saved.current = text;
      setDirty(h.getValue() !== text);
      setConflict(false);
      setUntracked(!r.tracked);
    } catch (e) {
      if (e instanceof FilesError && e.status === 409 && e.code === "changed-since") setConflict(true);
      else setError(e instanceof FilesError && e.status === 404 ? "This file was deleted. Overwrite to create it again." : whyFailed(e));
    } finally {
      setSaving(false);
    }
  };
  const saveNow = useRef<() => Promise<void>>(async () => {});
  saveNow.current = () => save(etag.current);

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    let alive = true;
    let mounted: EditorHandle | undefined;
    setState("loading");
    loadMonaco().then((m) => {
      if (!alive || !host.current) return;
      mounted = m.mountEditor(host.current, { value: initial.text, path, ariaLabel: `Editing ${path}` });
      mounted.onChange((v) => setDirty(v !== saved.current));
      mounted.onSave(() => void saveNow.current());
      handle.current = mounted;
      setState("ready");
    }, (e: unknown) => { if (alive) { setLoadError(whyFailed(e)); setState("failed"); } });
    return () => { alive = false; handle.current = null; mounted?.dispose(); };
  }, [initial, path, attempt]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b px-3 py-2">
        <h3 className="flex min-w-0 flex-[1_1_8rem] items-center gap-1.5 truncate text-sm font-medium" title={path}>
          <span className="truncate">{baseName(path)}</span>
          {dirty && <><span aria-hidden className="size-2 shrink-0 rounded-full bg-tone-warning-fg" /><span className="sr-only">Unsaved changes</span></>}
        </h3>
        <Button size="sm" disabled={!dirty || saving || state !== "ready"} onClick={() => void save(etag.current)}>
          {saving ? <LoaderCircle aria-hidden className="animate-spin" /> : <Save aria-hidden />}{saving ? "Saving…" : "Save"}
        </Button>
        {actions}
      </div>
      {conflict && (
        <Banner tone="warning" actions={<>
          <Button size="sm" variant="outline" onClick={onReload}>Reload</Button>
          <Button size="sm" variant="outline" onClick={() => void save("*")}>Overwrite</Button>
        </>}>
          <strong className="font-medium">This file changed since you opened it.</strong> Reload shows the new version and drops your edits. Overwrite saves yours over it.
        </Banner>
      )}
      {(error ?? note) && <Banner tone="danger">{error ?? note}</Banner>}
      {untracked && !error && <Banner tone="info">Saved. {UNTRACKED_SAVE_NOTE}</Banner>}
      {state === "loading" && <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><LoaderCircle aria-hidden className="size-4 animate-spin" />Loading editor…</p>}
      {state === "failed" && (
        <div role="alert" className="flex flex-col items-start gap-2 p-4 text-sm">
          <p className="text-tone-danger-fg">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </div>
      )}
      <div ref={host} hidden={state !== "ready"} className="min-h-0 flex-1" />
    </div>
  );
}

/** The Editor tab: nothing open, an image preview, a "download instead" card, or the text editor; `reload` re-reads the file. */
export function EditorPane({ root, path, onDirty, onMention }: { root: string; path: string | null; onDirty: (dirty: boolean) => void; onMention: (path: string) => void }) {
  const [tick, setTick] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const file = useFile(root, path ?? "", tick);
  useEffect(() => { if (!path) onDirty(false); }, [path, onDirty]);
  if (!path) return <Empty title="No file open" body="Pick a file in the Files tab to read or edit it here." />;
  if (!file) return <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><LoaderCircle aria-hidden className="size-4 animate-spin" />Opening {baseName(path)}…</p>;
  const compact = (
    <>
      <Button size="icon" variant="ghost" aria-label="Download" title="Download" className="max-sm:size-11" onClick={() => void downloadFile(root, path).then(() => setNote(null), (e: unknown) => setNote(whyFailed(e)))}><Download aria-hidden /></Button>
      <Button size="icon" variant="ghost" aria-label="Mention in chat" title="Mention in chat" className="max-sm:size-11" onClick={() => onMention(path)}><AtSign aria-hidden /></Button>
    </>
  );
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" onClick={() => void downloadFile(root, path).then(() => setNote(null), (e: unknown) => setNote(whyFailed(e)))}><Download aria-hidden />Download</Button>
      <Button size="sm" variant="outline" onClick={() => onMention(path)}><AtSign aria-hidden />Mention in chat</Button>
      {note && <p role="alert" className="w-full text-xs text-tone-danger-fg">{note}</p>}
    </div>
  );
  if (file.kind === "text") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TextEditor key={`${path}:${tick}`} root={root} path={path} initial={file} onDirty={onDirty} onReload={() => setTick((n) => n + 1)} actions={compact} note={note} />
      </div>
    );
  }
  return file.kind === "image" ? (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
      <h3 className="truncate text-sm font-medium" title={path}>{baseName(path)}</h3>
      <img src={file.url} alt={`Preview of ${baseName(path)}`} className="max-h-[60vh] max-w-full self-start rounded-md border object-contain" />
      {actions}
    </div>
  ) : (
    <Empty title={file.title} body={file.body} icon={file.icon} extra={actions} />
  );
}

function Empty({ title, body, icon = "unknown", extra }: { title: string; body: string; icon?: "unknown" | "warn"; extra?: ReactNode }) {
  const Icon = icon === "warn" ? TriangleAlert : FileQuestion;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <Icon aria-hidden className="size-8 text-muted-foreground" />
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="max-w-xs text-sm text-muted-foreground">{body}</p>
      {extra}
    </div>
  );
}
