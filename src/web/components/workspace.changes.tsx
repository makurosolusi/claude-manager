import { useEffect, useState } from "react";
import { History, LoaderCircle, Terminal, TriangleAlert, Undo2 } from "lucide-react";
import type { ChangeEntry, ChangedFile } from "../../host/shadow.types.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { DiffView } from "@/components/workspace.changes.diff.tsx";
import { undoAllLabel, UndoDialogs, useUndo } from "@/components/workspace.changes.undo.tsx";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { IconButton, Skeleton } from "@/components/workspace.panel.ui.tsx";
import { fmtRelative } from "@/lib/format.ts";
import { groupByReply, pillText, untrackedReplyNote, type ChangesState } from "@/lib/workspace.changes.ts";
import { baseName, parentOf } from "@/lib/workspace.files.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    status: { added: "New", modified: "Edited", deleted: "Deleted" },
    /** What the one-letter mark means, for its tooltip. */
    statusWord: { added: "Added", modified: "Modified", deleted: "Deleted" },
    kind: { turn: "Claude's reply", worker: "Background helper", manual: "Your edit", undo: "Undo" },
    undoPart: "Undo this part",
    gitTitle: "Undo needs one more step",
    gitKeeps: "Chat and files keep working without it. Come back here after the install finishes.",
    viewIn: (path: string) => `View changes in ${path}`,
    undoFile: (path: string) => `Undo ${path}`,
    section: (kind: string, when: string) => `${kind}, ${when}`,
    saving: "Your edits (saving…)",
    stillSaving: "Your edits are still being saved. You can undo them in a moment.",
    stillWorking: "Claude is still working on this. You can undo it when it finishes.",
    cantUndo: (note: string) => `${note}, so it can't be undone.`,
    noFiles: "No files changed.",
    changedFiles: "Changed files",
    cantShow: "Changes can't be shown right now",
    retry: "Try again",
    loading: "Loading changes…",
    noneTitle: "No changes yet",
    noneBody: "When Claude edits your files, each reply shows up here. You can look at what changed and undo it.",
    totals: (changes: number, files: number, more: boolean) => `${changes === 1 ? "1 change" : `${changes} changes`} · ${files === 1 ? "1 file" : `${files} files`}${more ? " so far" : ""}`,
    older: "Show older changes",
  },
  {
    status: { added: "Baru", modified: "Diedit", deleted: "Dihapus" },
    statusWord: { added: "Ditambahkan", modified: "Diubah", deleted: "Dihapus" },
    kind: { turn: "Balasan Claude", worker: "Helper di latar", manual: "Editan Anda", undo: "Pembatalan" },
    undoPart: "Batalkan bagian ini",
    gitTitle: "Perlu satu langkah lagi agar bisa membatalkan",
    gitKeeps: "Chat dan file tetap jalan tanpanya. Kembali ke sini setelah instalasi selesai.",
    viewIn: (path) => `Lihat perubahan di ${path}`,
    undoFile: (path) => `Batalkan perubahan ${path}`,
    section: (kind, when) => `${kind}, ${when}`,
    saving: "Editan Anda (menyimpan…)",
    stillSaving: "Editan Anda masih disimpan. Sebentar lagi bisa dibatalkan.",
    stillWorking: "Claude masih mengerjakan ini. Bisa dibatalkan setelah selesai.",
    cantUndo: (note) => `${note}, jadi tidak bisa dibatalkan.`,
    noFiles: "Tidak ada file yang berubah.",
    changedFiles: "File yang berubah",
    cantShow: "Perubahan belum bisa ditampilkan",
    retry: "Coba lagi",
    loading: "Memuat perubahan…",
    noneTitle: "Belum ada perubahan",
    noneBody: "Saat Claude mengedit file Anda, setiap balasan muncul di sini. Perubahannya bisa dilihat dan dibatalkan.",
    totals: (changes, files, more) => `${fmtInt(changes)} perubahan · ${fmtInt(files)} file${more ? " sejauh ini" : ""}`,
    older: "Tampilkan perubahan lama",
  },
);
const MINUS = "−";
/** One-letter status, coloured like a code review tool. */
const STATUS_MARK: Record<ChangedFile["status"], { letter: string; cls: string }> = {
  added: { letter: "A", cls: "text-tone-success-fg" }, modified: { letter: "M", cls: "text-tone-warning-fg" }, deleted: { letter: "D", cls: "text-tone-danger-fg" },
};
const isWork = (e: ChangeEntry) => e.kind === "turn" || e.kind === "worker";
/** The one command the guidance names, set apart as code. */
const COMMAND = /(xcode-select --install)/;

function GitMissing({ guidance }: { guidance: string }) {
  const t = SAY();
  return (
    <div role="status" className="m-3 flex flex-col gap-2 rounded-xl border border-tone-warning-border bg-tone-warning-bg p-4 text-sm text-tone-warning-fg">
      <p className="flex items-center gap-2 font-medium"><Terminal aria-hidden className="size-4" />{t.gitTitle}</p>
      <p>{guidance.split(COMMAND).map((part, i) => (i % 2 ? <code key={i} className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-xs">{part}</code> : part))}</p>
      <p className="text-xs">{t.gitKeeps}</p>
    </div>
  );
}

function FileRow({ f, disabled, busy, onView, onUndo }: { f: ChangedFile; disabled: boolean; busy: boolean; onView: () => void; onUndo: () => void }) {
  const mark = STATUS_MARK[f.status];
  const dir = parentOf(f.path);
  const t = SAY();
  return (
    <li className="group/file flex items-center gap-1 border-t pr-1.5 first:border-t-0 hover:bg-accent/50">
      <button type="button" onClick={onView} aria-label={t.viewIn(f.path)} title={f.path}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 pl-3 text-left text-[13px] focus-ring-inset max-sm:h-11">
        <FileIcon name={baseName(f.path)} />
        <Truncate className={`min-w-0 ${f.status === "deleted" ? "line-through decoration-muted-foreground/60" : ""}`}>{baseName(f.path)}</Truncate>
        {dir && <Truncate className="min-w-0 flex-1 text-xs text-muted-foreground">{dir}</Truncate>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs tabular-nums">
          {!f.binary && <><span className="text-tone-success-fg">+{f.added}</span><span className="text-tone-danger-fg">{MINUS}{f.removed}</span></>}
          <Tooltip side="top" content={t.statusWord[f.status]}><span className={`w-3 text-center font-mono font-semibold ${mark.cls}`}>{mark.letter}<span className="sr-only"> {t.status[f.status]}</span></span></Tooltip>
        </span>
      </button>
      <IconButton label={t.undoFile(f.path)} side="top" disabled={disabled || busy} onClick={onUndo} className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/file:opacity-100 focus-visible:opacity-100">
        {busy ? <LoaderCircle aria-hidden className="animate-spin" /> : <Undo2 aria-hidden />}
      </IconButton>
    </li>
  );
}

function EntryCard({ e, part, focused, undo, onView }: { e: ChangeEntry; /** Its reply has more entries than this one. */ part: boolean; focused: boolean; undo: ReturnType<typeof useUndo>; onView: (path: string) => void }) {
  const open = e.state === "open";
  const untracked = e.state === "untracked";
  const stats = pillText(e);
  const t = SAY();
  // One of several entries of a reply: its Undo reaches this entry only, so it never says "reply".
  const undoLabel = part && e.kind === "turn" ? t.undoPart : undoAllLabel(e.kind);
  return (
    <section id={`change-${e.id}`} aria-label={t.section(t.kind[e.kind], fmtRelative(e.at, Date.now()))} className={`overflow-hidden rounded-[10px] border bg-card ${focused ? "ring-2 ring-ring" : ""}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 pr-1.5 pl-3">
        <h3 className="flex min-w-0 flex-1 flex-col text-[13px] font-medium">
          <span className="truncate">{open && e.kind === "manual" ? t.saving : (e.label ?? t.kind[e.kind])}</span>
          <span className="text-xs font-normal text-muted-foreground"><RelativeTime iso={e.at} clock />{stats && <> · {stats}</>}</span>
        </h3>
        {!open && !untracked && e.files.length > 0 && (
          <Button size="xs" variant="ghost" className="h-7 text-muted-foreground hover:text-foreground max-sm:min-h-11" disabled={undo.busy !== null} onClick={() => undo.ask(e, undefined, undoLabel)}>
            {undo.busy === `${e.id}:` ? <LoaderCircle aria-hidden className="animate-spin" /> : <Undo2 aria-hidden />}{undoLabel}
          </Button>
        )}
      </header>
      {open && <p className="flex items-center gap-2 px-3 pb-2 text-xs text-muted-foreground"><LoaderCircle aria-hidden className="size-3.5 animate-spin" />{e.kind === "manual" ? t.stillSaving : t.stillWorking}</p>}
      {untracked && <p className="px-3 pb-2 text-xs text-muted-foreground">{t.cantUndo(untrackedReplyNote())}</p>}
      {!open && !untracked && (e.files.length === 0 ? <p className="px-3 pb-2 text-xs text-muted-foreground">{t.noFiles}</p> : (
        <ul aria-label={t.changedFiles} className="border-t">
          {e.files.map((f) => <FileRow key={f.path} f={f} disabled={undo.busy !== null} busy={undo.busy === `${e.id}:${f.path}`} onView={() => onView(f.path)} onUndo={() => undo.ask(e, f.path)} />)}
        </ul>
      ))}
    </section>
  );
}

/** The Changes tab: replies newest first with their files, a diff for each file, Undo per file or reply, and a plain card when git is missing. */
export function ChangesTab({ root, state, focusEntry, onToast }: { root: string; state: ChangesState; focusEntry: string | null; onToast: (text: string) => void }) {
  const [viewing, setViewing] = useState<{ entry: ChangeEntry; path: string } | null>(null);
  const [sideBySide, setSideBySide] = useState(false);
  const undo = useUndo(root, state.upsert, onToast);
  useEffect(() => { if (focusEntry) document.getElementById(`change-${focusEntry}`)?.scrollIntoView({ block: "nearest" }); }, [focusEntry, state.entries.length]);

  const confirmUndo = <UndoDialogs undo={undo} onConfirm={() => setViewing(null)} />;
  if (viewing) {
    const entry = state.entries.find((e) => e.id === viewing.entry.id) ?? viewing.entry;
    return (
      <>
        <DiffView root={root} entry={entry} path={viewing.path} undoable={entry.state === "done"} sideBySide={sideBySide} onSideBySide={setSideBySide} onBack={() => setViewing(null)} onUndo={() => undo.ask(entry, viewing.path)} />
        {confirmUndo}
      </>
    );
  }
  const { list, error } = state;
  const t = SAY();
  if (error) return <Notice icon="warn" title={t.cantShow} body={error} action={<Button size="sm" variant="outline" onClick={state.reload}>{t.retry}</Button>} />;
  if (!list) return <div className="flex flex-col gap-3 p-3">{[0, 1, 2].map((i) => <Skeleton key={i} label={t.loading} rows={3} className="rounded-[10px] border" />)}</div>;
  if (!list.available) return <GitMissing guidance={list.guidance} />;
  if (list.entries.length === 0) return <Notice icon="history" title={t.noneTitle} body={t.noneBody} />;
  const fileCount = new Set(list.entries.flatMap((e) => e.files.map((f) => f.path))).size;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <p className="sticky top-0 z-10 border-b bg-background/95 px-3 py-2 text-xs text-muted-foreground backdrop-blur">
        {t.totals(list.entries.length, fileCount, !!list.next)}
      </p>
      {undo.message && <p role={undo.message.ok ? "status" : "alert"} className={`m-3 mb-0 rounded-lg border px-3 py-2 text-[13px] ${undo.message.ok ? "border-border bg-muted text-muted-foreground" : "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg"}`}>{undo.message.text}</p>}
      <div className="flex flex-col gap-2 p-3">
        {groupByReply(list.entries).map((g) => (
          <div key={g.key} className="flex flex-col gap-2">
            {g.entries.map((e) => <EntryCard key={e.id} e={e} part={g.entries.filter(isWork).length > 1} focused={focusEntry === e.id} undo={undo} onView={(path) => setViewing({ entry: e, path })} />)}
          </div>
        ))}
        {list.next && <Button variant="outline" size="sm" onClick={state.loadMore}>{t.older}</Button>}
      </div>
      {confirmUndo}
    </div>
  );
}

function Notice({ icon, title, body, action }: { icon: "warn" | "history"; title: string; body: string; action?: React.ReactNode }) {
  const Icon = icon === "warn" ? TriangleAlert : History;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <Icon aria-hidden className="size-8 text-muted-foreground/70" strokeWidth={1.5} />
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="max-w-xs text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  );
}
