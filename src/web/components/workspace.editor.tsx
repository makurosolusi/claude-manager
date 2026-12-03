import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AtSign, ChevronRight, Download, FileQuestion, LoaderCircle, Save, TriangleAlert } from "lucide-react";
import { renderMarkdown } from "@/components/claude.md.preview.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { IconButton, Skeleton } from "@/components/workspace.panel.ui.tsx";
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

const MARKDOWN = /\.(md|mdx|markdown)$/i;
/** Prose wraps; code keeps one screen line per source line so line numbers stay put. */
const WRAPS = /\.(md|mdx|markdown|txt|rst)$/i;
const SAVE_HINT = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform) ? "⌘S" : "Ctrl+S";
const SEG = "inline-flex h-6 items-center rounded px-2 text-xs font-medium outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-9";

/** The file's folders as a quiet trail and its name with its icon; the full path is the tooltip. */
function Crumbs({ path }: { path: string }) {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  return (
    <nav aria-label="File path" title={path} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-[13px] text-muted-foreground">
      {parts.length > 0 && <span className="flex min-w-0 shrink items-center gap-0.5 truncate">{parts.map((p, i) => <span key={i} className="flex shrink-0 items-center gap-0.5 last:shrink">{p}<ChevronRight aria-hidden className="size-3 shrink-0 opacity-60" /></span>)}</span>}
      <span aria-current="page" className="flex shrink-0 items-center gap-1.5 font-medium text-foreground"><FileIcon name={name} />{name}</span>
    </nav>
  );
}

/** The bar above every open file: path crumbs on the left, the file's actions on the right. */
function Bar({ path, children }: { path: string; children: ReactNode }) {
  return <div className="flex h-9 flex-none items-center gap-1 border-b px-3 max-sm:h-12"><Crumbs path={path} /><div className="flex flex-none items-center gap-0.5">{children}</div></div>;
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

interface TextProps { root: string; path: string; initial: { text: string; etag: string }; onDirty: (dirty: boolean) => void; onReload: () => void; onSaved: () => void; actions: ReactNode; note: string | null; active: boolean }

/** Monaco on one text file: Save (emphasised only with unsaved edits) and Cmd/Ctrl+S, Markdown Edit / Preview, and the "changed since you opened it" Reload / Overwrite choice. */
function TextEditor({ root, path, initial, onDirty, onReload, onSaved, actions, note, active }: TextProps) {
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
  const [preview, setPreview] = useState<string | null>(null);
  const md = MARKDOWN.test(path);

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
      onSaved();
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
  // A hidden tab lays Monaco out at ~0 px wide; automaticLayout only catches up a frame after the tab shows again, and a click or
  // keystroke in that frame scrolls the text sideways to "reveal" the cursor in a 5 px viewport. Measure before the first paint instead.
  useLayoutEffect(() => { if (active && state === "ready") handle.current?.relayout(); }, [active, state, preview]);
  useEffect(() => {
    let alive = true;
    let mounted: EditorHandle | undefined;
    setState("loading");
    loadMonaco().then((m) => {
      if (!alive || !host.current) return;
      mounted = m.mountEditor(host.current, { value: initial.text, path, ariaLabel: `Editing ${path}`, wordWrap: WRAPS.test(path) });
      mounted.onChange((v) => setDirty(v !== saved.current));
      mounted.onSave(() => void saveNow.current());
      handle.current = mounted;
      setState("ready");
    }, (e: unknown) => { if (alive) { setLoadError(whyFailed(e)); setState("failed"); } });
    return () => { alive = false; handle.current = null; mounted?.dispose(); };
  }, [initial, path, attempt]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar path={path}>
        {md && (
          <div role="group" aria-label="Markdown view" className="mr-1 flex rounded-md bg-muted p-0.5">
            <button type="button" aria-pressed={preview === null} onClick={() => setPreview(null)} className={`${SEG} ${preview === null ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>Edit</button>
            <button type="button" aria-pressed={preview !== null} disabled={state !== "ready"} onClick={() => setPreview(handle.current?.getValue() ?? initial.text)} className={`${SEG} ${preview !== null ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>Preview</button>
          </div>
        )}
        {actions}
        <Tooltip side="bottom" content={<>Save <kbd className="ml-1 text-muted-foreground">{SAVE_HINT}</kbd></>}>
          <Button size="xs" variant={dirty ? "default" : "ghost"} disabled={!dirty || saving || state !== "ready"} onClick={() => void save(etag.current)} className="ml-1 h-7 max-sm:min-h-11 disabled:opacity-60">
            {saving ? <LoaderCircle aria-hidden className="animate-spin" /> : <Save aria-hidden />}{saving ? "Saving…" : dirty ? "Save" : "Saved"}
          </Button>
        </Tooltip>
      </Bar>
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
      {state === "loading" && <Skeleton label="Loading editor…" rows={10} />}
      {state === "failed" && (
        <div role="alert" className="flex flex-col items-start gap-2 p-4 text-sm">
          <p className="text-tone-danger-fg">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </div>
      )}
      <div ref={host} hidden={state !== "ready" || preview !== null} className="min-h-0 flex-1" />
      {preview !== null && <article aria-label={`Preview of ${baseName(path)}`} className="min-h-0 flex-1 overflow-auto px-6 py-5 text-sm leading-relaxed break-words [&>*+*]:mt-3 [&_h1]:text-xl [&_h2]:border-b [&_h2]:pb-1 [&_pre]:p-3">{renderMarkdown(preview)}</article>}
    </div>
  );
}

/** One open file in the Editor tab: an image preview, a "download instead" card, or the text editor; `reload` re-reads the file. */
/** `active`: this file's tab is the one on screen (its editor re-measures when it becomes so). */
export function EditorPane({ root, path, active, onDirty, onMention, onToast }: { root: string; path: string; active: boolean; onDirty: (dirty: boolean) => void; onMention: (path: string) => void; onToast: (text: string) => void }) {
  const [tick, setTick] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const file = useFile(root, path, tick);
  if (!file) return <><Bar path={path}>{null}</Bar><Skeleton label={`Opening ${baseName(path)}…`} rows={10} /></>;
  const download = () => void downloadFile(root, path).then(() => setNote(null), (e: unknown) => setNote(whyFailed(e)));
  const actions = (
    <>
      <IconButton label="Mention in chat" onClick={() => onMention(path)}><AtSign aria-hidden /></IconButton>
      <IconButton label="Download" onClick={download}><Download aria-hidden /></IconButton>
    </>
  );
  if (file.kind === "text") {
    return <TextEditor key={`${path}:${tick}`} root={root} path={path} initial={file} onDirty={onDirty} onReload={() => setTick((n) => n + 1)} onSaved={() => onToast(`Saved ${baseName(path)}`)} actions={actions} note={note} active={active} />;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar path={path}>{actions}</Bar>
      {note && <Banner tone="danger">{note}</Banner>}
      {file.kind === "image" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-6">
          <img src={file.url} alt={`Preview of ${baseName(path)}`} className="max-h-full max-w-full rounded-md object-contain shadow-sm" />
        </div>
      ) : (
        <Empty title={file.title} body={file.body} icon={file.icon} extra={<Button size="sm" variant="outline" onClick={download}><Download aria-hidden />Download</Button>} />
      )}
    </div>
  );
}

/** The Editor tab with nothing open. */
export const NoFileOpen = () => <Empty title="No file open" body="Pick a file in the Files tab to read or edit it here." />;

function Empty({ title, body, icon = "unknown", extra }: { title: string; body: string; icon?: "unknown" | "warn"; extra?: ReactNode }) {
  const Icon = icon === "warn" ? TriangleAlert : FileQuestion;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <Icon aria-hidden className="size-8 text-muted-foreground/70" strokeWidth={1.5} />
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="max-w-xs text-sm text-muted-foreground">{body}</p>
      {extra}
    </div>
  );
}
