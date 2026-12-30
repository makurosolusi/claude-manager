import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BlobLightbox } from "@/components/chat.lightbox.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { AtSign, ChevronRight, Download, FileQuestion, Save, TriangleAlert } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Markdown } from "@/components/claude.md.preview.tsx";
import { Button } from "@/components/ui/button.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { IconButton, Skeleton } from "@/components/workspace.panel.ui.tsx";
import { ConflictBanner } from "@/components/workspace.editor.conflict.tsx";
import { PlainText } from "@/components/workspace.editor.plain.tsx";
import { untrackedSaveNote } from "@/lib/workspace.changes.ts";
import { words } from "../../lang/lang.ts";
import { deletedNote, useAutosave, type SaveState } from "@/lib/workspace.autosave.ts";
import { useDownloading } from "@/lib/workspace.downloading.ts";
import { baseName, fetchRaw, FilesError, IMAGE_EXT, readText, whyFailed } from "@/lib/workspace.files.ts";
import { loadedMonaco, loadMonaco } from "@/lib/workspace.monaco.load.ts";
import type { EditorHandle } from "@/components/workspace.monaco.ts";

const SAY = words(
  {
    notText: "This file can't be shown as text",
    notTextBody: "It isn't a text file. You can download it instead.",
    tooLarge: "This file is too large to edit here",
    tooLargeBody: "Files over 2 MB can only be downloaded.",
    gone: "This file no longer exists",
    goneBody: "It may have been moved or deleted.",
    notOpened: "This file could not be opened",
    macSave: "⌘S",
    otherSave: "Ctrl+S",
    hint: "Tab indents · Esc to leave",
    filePath: "File path",
    pill: { saved: "Saved", unsaved: "Unsaved", saving: "Saving…", conflict: "Conflict", error: "Not saved" },
    editing: (path: string) => `Editing ${path}`,
    mdView: "Markdown view",
    edit: "Edit",
    preview: "Preview",
    saveState: (state: string) => `Save state: ${state}`,
    saveNow: "Save now",
    save: "Save",
    saved: (note: string) => `Saved. ${note}`,
    loading: "Loading editor…",
    retry: "Try again",
    previewOf: (name: string) => `Preview of ${name}`,
    opening: (name: string) => `Opening ${name}…`,
    mention: "Mention in chat",
    downloading: "Downloading…",
    download: "Download",
    noFile: "No file open",
    pick: "Pick a file in the Files tab to read or edit it here.",
    openFile: "Open a file",
  },
  {
    notText: "File ini tidak bisa ditampilkan sebagai teks",
    notTextBody: "Ini bukan file teks. Anda bisa men-download-nya.",
    tooLarge: "File ini terlalu besar untuk diedit di sini",
    tooLargeBody: "File di atas 2 MB hanya bisa di-download.",
    gone: "File ini sudah tidak ada",
    goneBody: "Mungkin sudah dipindah atau dihapus.",
    notOpened: "File ini tidak bisa dibuka",
    macSave: "⌘S",
    otherSave: "Ctrl+S",
    hint: "Tab untuk indentasi · Esc untuk keluar",
    filePath: "Lokasi file",
    pill: { saved: "Tersimpan", unsaved: "Belum disimpan", saving: "Menyimpan…", conflict: "Bentrok", error: "Gagal disimpan" },
    editing: (path) => `Mengedit ${path}`,
    mdView: "Tampilan Markdown",
    edit: "Ubah",
    preview: "Preview",
    saveState: (state) => `Status simpan: ${state}`,
    saveNow: "Simpan sekarang",
    save: "Simpan",
    saved: (note) => `Tersimpan. ${note}`,
    loading: "Memuat editor…",
    retry: "Coba lagi",
    previewOf: (name) => `Preview ${name}`,
    opening: (name) => `Membuka ${name}…`,
    mention: "Sebut di chat",
    downloading: "Men-download…",
    download: "Download",
    noFile: "Belum ada file terbuka",
    pick: "Pilih file di tab File untuk membaca atau mengeditnya di sini.",
    openFile: "Buka file",
  },
);

type Loaded =
  | { kind: "text"; text: string; etag: string }
  | { kind: "image"; url: string; blob: Blob }
  | { kind: "message"; icon: "unknown" | "warn"; title: string; body: string };

/** Loads one project file the way the editor shows it: text, an image preview, or a reason it cannot be opened here. */
function useFile(root: string, path: string): Loaded | undefined {
  const [file, setFile] = useState<Loaded>();
  useEffect(() => {
    let alive = true;
    let url: string | undefined;
    setFile(undefined);
    if (!path) return;
    const show = (l: Loaded) => { if (alive) setFile(l); };
    (IMAGE_EXT.test(path)
      ? fetchRaw(root, path).then((b) => { url = URL.createObjectURL(b); show({ kind: "image", url, blob: b }); })
      : readText(root, path).then((f) => show({ kind: "text", text: f.text, etag: f.etag }))
    ).catch((e: unknown) => {
      if (e instanceof FilesError && e.code === "binary") show({ kind: "message", icon: "unknown", title: SAY().notText, body: SAY().notTextBody });
      else if (e instanceof FilesError && e.code === "too-large") show({ kind: "message", icon: "unknown", title: SAY().tooLarge, body: SAY().tooLargeBody });
      else if (e instanceof FilesError && e.status === 404) show({ kind: "message", icon: "warn", title: SAY().gone, body: SAY().goneBody });
      else show({ kind: "message", icon: "warn", title: SAY().notOpened, body: whyFailed(e) });
    });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [root, path]);
  return file;
}

const MARKDOWN = /\.(md|mdx|markdown)$/i;
/** Prose wraps; code keeps one screen line per source line so line numbers stay put. */
const WRAPS = /\.(md|mdx|markdown|txt|rst)$/i;
const isMac = typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform);
/** Under the editor: Tab indents (Monaco keeps it), so the way out is Esc (workspace.monaco.ts). The English text; on screen it is `SAY().hint`. */
export const EDITOR_HINT = SAY("en").hint;
/** The grey bars wait this long: a file that arrives sooner never flashes them. */
const BARS_AFTER_MS = 150;
const SEG ="inline-flex h-6 items-center rounded px-2 text-xs font-medium outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-9";

/** The file's folders as a quiet trail and its name with its icon; the full path is the tooltip. */
function Crumbs({ path }: { path: string }) {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  return (
    <nav aria-label={SAY().filePath}title={path} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-[13px] text-muted-foreground">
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

/** While the file's own text is on its way. */
function Opening({ label }: { label: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLate(true), BARS_AFTER_MS); return () => clearTimeout(timer); }, []);
  return late ? <Skeleton label={label} rows={10} /> : null;
}

/** Scroll to `line`; a new `n` scrolls again even to the same line. */
export interface Reveal { line: number; n: number }
interface TextProps { reveal?: Reveal; root: string; path: string; initial: { text: string; etag: string }; onDirty: (dirty: boolean) => void; actions: ReactNode; note: string | null; active: boolean; closing?: boolean; onClosing?: (saved: boolean) => void }


/** Monaco on one text file: autosave with a visible state, Save now (and Cmd/Ctrl+S), Markdown Edit / Preview, and the Compare / Use disk version / Keep mine choice when the file changes on disk under your edits. */
function TextEditor({ root, path, initial, onDirty, actions, note, active, reveal, closing, onClosing }: TextProps) {
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<EditorHandle | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<string | null>(null);
  const md = MARKDOWN.test(path);
  /** Where he scrolled the plain text; `pending` is that place until the editor, on screen, has taken it over. */
  const plainAt = useRef({ top: 0, left: 0 });
  const pending = useRef<{ top: number; left: number } | null>(null);
  const onPlainScroll = useCallback((top: number, left: number) => { plainAt.current = { top, left }; }, []);
  const auto = useAutosave({ root, path, handle, host, initial, ready: state === "ready", active });
  const { state: save, error } = auto;
  const dirty = save !== "saved";
  const saveNow = useRef(auto.saveNow);
  saveNow.current = auto.saveNow;
  const onEdit = useRef(auto.onEdit);
  onEdit.current = auto.onEdit;

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  // The tab was asked to close: save through the same save as ever, then say whether the text is on disk.
  // A save that already failed gets one more try per ×; `tried` keeps it from going round.
  // Not when the file was deleted: that try would recreate or overwrite it, so he is asked instead.
  const tried = useRef(false);
  useEffect(() => {
    if (!closing) { tried.current = false; return; }
    if (save === "saving") tried.current = true;
    else if (!auto.deleted && (save === "unsaved" || (save === "error" && !tried.current))) { tried.current = true; saveNow.current(); }
    else onClosing?.(save === "saved");
  }, [closing, save]);
  const flush = useRef(auto.flush);
  flush.current = auto.flush;
  // Closing the file saves first: this runs before the editor is disposed below, and useAutosave's own clean-up only after that.
  useLayoutEffect(() => () => flush.current(), []);
  // An editor that is already loaded mounts before the first paint.
  useLayoutEffect(() => {
    let alive = true;
    let mounted: EditorHandle | undefined;
    const mount = (m: NonNullable<ReturnType<typeof loadedMonaco>>) => {
      if (!host.current) return;
      mounted = m.mountEditor(host.current, { value: initial.text, path, ariaLabel: SAY().editing(path), wordWrap: WRAPS.test(path) });
      mounted.onChange((v) => onEdit.current(v));
      mounted.onSave(() => saveNow.current());
      handle.current = mounted;
      pending.current = plainAt.current;
      setState("ready");
    };
    const ready = loadedMonaco();
    if (ready) mount(ready);
    else {
      setState("loading");
      loadMonaco().then((m) => { if (alive) mount(m); }, (e: unknown) => { if (alive) { setLoadError(whyFailed(e)); setState("failed"); } });
    }
    return () => { alive = false; handle.current = null; mounted?.dispose(); };
  }, [initial, path, attempt]);
  // A line to show wins over the plain text's scroll position.
  useEffect(() => { if (reveal && state === "ready") { pending.current = null; handle.current?.revealLine(reveal.line); } }, [reveal, state, initial]);
  // A hidden tab lays Monaco out at ~0 px wide; automaticLayout only catches up a frame after the tab shows again, and a click or
  // keystroke in that frame scrolls the text sideways to "reveal" the cursor in a 5 px viewport. Measure before the first paint instead.
  useLayoutEffect(() => { if (active && state === "ready") handle.current?.relayout(); }, [active, state, preview]);
  // Before the first paint of the editor, and only once it has a size to scroll in (not while this tab or the Markdown editor is hidden).
  useLayoutEffect(() => {
    if (!active || state !== "ready" || preview !== null || !pending.current) return;
    handle.current?.scrollTo(pending.current.top, pending.current.left);
    pending.current = null;
  }, [active, state, preview, initial]);
  const t = SAY();
  const pill: Record<SaveState, string> = t.pill;
  const saveLabel = auto.deleted ? deletedNote() : pill[save];
  const plainShown = state === "failed" || (state === "loading" && !loadedMonaco());

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar path={path}>
        {md && (
          <div role="group" aria-label={t.mdView} className="mr-1 flex rounded-md bg-muted p-0.5">
            <button type="button" aria-pressed={preview === null} onClick={() => setPreview(null)} className={`${SEG} ${preview === null ? "bg-tone-info-bg text-tone-info-fg" : "text-muted-foreground hover:text-foreground"}`}>{t.edit}</button>
            <button type="button" aria-pressed={preview !== null} onClick={() => setPreview(handle.current?.getValue() ?? initial.text)} className={`${SEG} ${preview !== null ? "bg-tone-info-bg text-tone-info-fg" : "text-muted-foreground hover:text-foreground"}`}>{t.preview}</button>
          </div>
        )}
        {actions}
        <span role="status" aria-label={t.saveState(saveLabel)} data-save={save} className={`ml-1 text-xs ${save === "conflict" || save === "error" ? "font-medium text-tone-warning-fg" : "text-muted-foreground"}`}>{saveLabel}</span>
        <Tooltip side="bottom" content={<>{t.saveNow} <kbd className="ml-1 text-muted-foreground">{isMac ? t.macSave : t.otherSave}</kbd></>}>
          <Button size="xs" busy={save === "saving" && "write"} variant={save === "unsaved" || save === "error" ? "default" : "ghost"} disabled={(save !== "unsaved" && save !== "error") || state !== "ready"} onClick={auto.saveNow} className="h-7 max-sm:min-h-11 disabled:opacity-60">
            <Save aria-hidden />{t.save}
          </Button>
        </Tooltip>
      </Bar>
      {save === "conflict" && <ConflictBanner path={path} mine={() => handle.current?.getValue() ?? ""} disk={auto.disk} onUseDisk={auto.takeDisk} onKeepMine={auto.keepMine} />}
      {(error ?? note) && <Banner tone="danger">{error ?? note}</Banner>}
      {auto.untracked && !error && save !== "conflict" && <Banner tone="info">{t.saved(untrackedSaveNote())}</Banner>}
      {state === "loading" && plainShown && <p role="status" className="sr-only">{t.loading}</p>}
      {state === "failed" && (
        <div role="alert" className="flex flex-col items-start gap-2 p-4 text-sm">
          <p className="text-tone-danger-fg">{loadError}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>{t.retry}</Button>
        </div>
      )}
      {/* Until the editor is there it mounts unseen but full size, under the plain text, so it takes the place with no blank frame. */}
      <div hidden={preview !== null} className="relative flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
        <div ref={host} className={state === "ready" ? "min-h-0 flex-1" : "absolute inset-0 [visibility:hidden]"} />
        {plainShown && <PlainText text={initial.text} wrap={WRAPS.test(path)} reveal={reveal} onScroll={onPlainScroll} />}
      </div>
      {state === "ready" && preview === null && <p className="flex-none border-t px-3 py-1 text-xs text-muted-foreground max-sm:hidden">{t.hint}</p>}
      {preview !== null && <article aria-label={t.previewOf(baseName(path))} data-select-source="preview" className="min-h-0 flex-1 overflow-auto px-6 py-5 text-sm leading-relaxed break-words [&>*+*]:mt-3 [&_h1]:text-xl [&_h2]:border-b [&_h2]:pb-1 [&_pre]:p-3"><Markdown text={preview} /></article>}
    </div>
  );
}

/** One open file in the Editor tab: an image preview, a "download instead" card, or the text editor. */
/** `active`: this file's tab is the one on screen (its editor re-measures when it becomes so).
 *  `closing`: its tab is waiting to close; `onClosing` answers after the save: true when the text is on disk. */
export function EditorPane({ root, path, active, reveal, onDirty, onMention, closing, onClosing }: { closing?: boolean; onClosing?: (saved: boolean) => void; reveal?: Reveal; root: string; path: string; active: boolean; onDirty: (dirty: boolean) => void; onMention: (path: string) => void; onToast?: (text: string) => void }) {
  const [note, setNote] = useState<string | null>(null);
  const file = useFile(root, path);
  const downloads = useDownloading(root, setNote);
  const [zoomed, setZoomed] = useState(false);
  const pictures = useMemo(() => (file?.kind === "image" ? [{ key: path, blob: file.blob, label: baseName(path), size: file.blob.size }] : []), [file]);
  const t = SAY();
  if (!file) return <><Bar path={path}>{null}</Bar><Opening key={path} label={t.opening(baseName(path))} /></>;
  const downloading = downloads.busy.has(path);
  const download = () => { setNote(null); downloads.start(path); };
  const actions = (
    <>
      <IconButton label={t.mention} onClick={() => onMention(path)}><AtSign aria-hidden /></IconButton>
      <IconButton label={downloading ? t.downloading : t.download}onClick={download} disabled={downloading} aria-busy={downloading || undefined}>
        {downloading ? <ActMark act="send" className="text-current" /> : <Download aria-hidden />}
      </IconButton>
    </>
  );
  if (file.kind === "text") {
    return <TextEditor key={path} root={root} path={path} initial={file} onDirty={onDirty} actions={actions} note={note} active={active} reveal={reveal} closing={closing} onClosing={onClosing} />;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Bar path={path}>{actions}</Bar>
      {note && <Banner tone="danger">{note}</Banner>}
      {file.kind === "image" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-6">
          <PictureButton name={baseName(path)} onOpen={() => setZoomed(true)} className="size-full min-h-0">
            <img src={file.url} alt={t.previewOf(baseName(path))} className="max-h-full max-w-full rounded-md object-contain shadow-sm" />
          </PictureButton>
          {zoomed && <BlobLightbox pictures={pictures} start={path} onClose={() => setZoomed(false)} />}
        </div>
      ) : (
        <Empty title={file.title} body={file.body} icon={file.icon} extra={<Button size="sm" variant="outline" onClick={download} busy={downloading && "send"}><Download aria-hidden />{downloading ? t.downloading : t.download}</Button>} />
      )}
    </div>
  );
}

/** The Editor tab with nothing open. */
export const NoFileOpen = ({ onFiles }: { onFiles: () => void }) => {
  const t = SAY();
  return <EmptyState size="compact" icon={FileQuestion} title={t.noFile} line={t.pick} action={{ label: t.openFile, onClick: onFiles }} />;
};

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
