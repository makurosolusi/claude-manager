import { useEffect, useState } from "react";
import { History, LoaderCircle, Terminal, TriangleAlert, Undo2 } from "lucide-react";
import type { ChangeEntry, ChangedFile } from "../../host/shadow.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { DiffView } from "@/components/workspace.changes.diff.tsx";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { IconButton, Skeleton } from "@/components/workspace.panel.ui.tsx";
import { fmtRelative } from "@/lib/format.ts";
import { groupByReply, pillText, undoChange, undoReach, UNTRACKED_REPLY_NOTE, type ChangesState } from "@/lib/workspace.changes.ts";
import { baseName, FilesError, parentOf, whyFailed } from "@/lib/workspace.files.ts";

const MINUS = "−";
const STATUS_LABEL: Record<ChangedFile["status"], string> = { added: "New", modified: "Edited", deleted: "Deleted" };
/** What the one-letter mark means, for its tooltip. */
const STATUS_WORD: Record<ChangedFile["status"], string> = { added: "Added", modified: "Modified", deleted: "Deleted" };
/** One-letter status, coloured like a code review tool. */
const STATUS_MARK: Record<ChangedFile["status"], { letter: string; cls: string }> = {
  added: { letter: "A", cls: "text-tone-success-fg" }, modified: { letter: "M", cls: "text-tone-warning-fg" }, deleted: { letter: "D", cls: "text-tone-danger-fg" },
};
const KIND_LABEL: Record<ChangeEntry["kind"], string> = { turn: "Claude's reply", worker: "Background helper", manual: "Your edit", undo: "Undo" };
/** The whole-entry Undo button: a reply, a helper's work, one of your own saves, or an earlier undo. */
const UNDO_ALL_LABEL: Record<ChangeEntry["kind"], string> = { turn: "Undo reply", worker: "Undo helper's changes", manual: "Undo this change", undo: "Undo the undo" };
/** One of several entries of a reply: its Undo reaches this entry only, so it never says "reply". */
const UNDO_PART_LABEL = "Undo this part";
const isWork = (e: ChangeEntry) => e.kind === "turn" || e.kind === "worker";
const SHOWN_CONFLICTS = 5;
/** The one command the guidance names, set apart as code. */
const COMMAND = /(xcode-select --install)/;

/** Why an Undo was refused, in the owner's words. */
function undoReason(e: unknown): string {
  if (e instanceof FilesError && e.code === "open") return "Claude is still working on this reply. You can undo it when it finishes.";
  if (e instanceof FilesError && e.code === "untracked") return `${UNTRACKED_REPLY_NOTE}, so there is nothing to undo.`;
  if (e instanceof FilesError && e.code === "host-down") return "Undo needs Claude's background service, which is off right now.";
  return whyFailed(e);
}

interface Pending { entryId: string; path?: string; conflicts: string[] }
/** An Undo waiting for the owner's yes: what it puts back, in plain words. */
interface Asking { entryId: string; path?: string; title: string; body: string }

/** Undo for a file or a whole reply, after a plain-words confirm; files changed since are listed and only replaced after "Undo anyway". */
function useUndo(root: string, onEntry: (e: ChangeEntry) => void, onToast: (text: string) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const run = async (entryId: string, path?: string, force?: boolean) => {
    setBusy(`${entryId}:${path ?? ""}`);
    setMessage({ ok: true, text: "Undoing... this can take a while in a big project." });
    try {
      const r = await undoChange(root, { entryId, ...(path ? { path } : {}), ...(force ? { force } : {}) });
      if (r.conflicts.length > 0 && !r.entry) { setMessage(null); setPending({ entryId, path, conflicts: r.conflicts }); return; }
      if (r.entry) onEntry(r.entry);
      setPending(null);
      setMessage(null);
      onToast(r.undone.length === 1 ? "Undid 1 file" : `Undid ${r.undone.length} files`);
    } catch (e) {
      const conflicts = e instanceof FilesError && e.code === "changed-since" && Array.isArray(e.body.conflicts) ? (e.body.conflicts as string[]) : null;
      if (conflicts) { setMessage(null); setPending({ entryId, path, conflicts }); }
      else setMessage({ ok: false, text: undoReason(e) });
    } finally {
      setBusy(null);
    }
  };
  /** Asks first: a whole entry (`label`, its button) by its reach, or one file by name. */
  const ask = (e: ChangeEntry, path?: string, label: string = UNDO_ALL_LABEL[e.kind]) => setAsking(path
    ? { entryId: e.id, path, title: `Undo changes to ${baseName(path)}?`, body: `${path} goes back to how it was before this change. Other files stay as they are.` }
    : { entryId: e.id, title: `${label}?`, body: `${undoReach(e)} You can undo the undo afterwards.` });
  const confirm = () => { const a = asking; setAsking(null); if (a) void run(a.entryId, a.path); };
  return { busy, pending, asking, message, run, ask, confirm, dismissAsk: () => setAsking(null), cancel: () => setPending(null) };
}

function GitMissing({ guidance }: { guidance: string }) {
  return (
    <div role="status" className="m-3 flex flex-col gap-2 rounded-xl border border-tone-warning-border bg-tone-warning-bg p-4 text-sm text-tone-warning-fg">
      <p className="flex items-center gap-2 font-medium"><Terminal aria-hidden className="size-4" />Undo needs one more step</p>
      <p>{guidance.split(COMMAND).map((part, i) => (i % 2 ? <code key={i} className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-xs">{part}</code> : part))}</p>
      <p className="text-xs">Chat and files keep working without it. Come back here after the install finishes.</p>
    </div>
  );
}

function FileRow({ f, disabled, busy, onView, onUndo }: { f: ChangedFile; disabled: boolean; busy: boolean; onView: () => void; onUndo: () => void }) {
  const mark = STATUS_MARK[f.status];
  const dir = parentOf(f.path);
  return (
    <li className="group/file flex items-center gap-1 border-t pr-1.5 first:border-t-0 hover:bg-accent/50">
      <button type="button" onClick={onView} aria-label={`View changes in ${f.path}`} title={f.path}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 pl-3 text-left text-[13px] focus-ring-inset max-sm:h-11">
        <FileIcon name={baseName(f.path)} />
        <Truncate className={`min-w-0 ${f.status === "deleted" ? "line-through decoration-muted-foreground/60" : ""}`}>{baseName(f.path)}</Truncate>
        {dir && <Truncate className="min-w-0 flex-1 text-xs text-muted-foreground">{dir}</Truncate>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs tabular-nums">
          {!f.binary && <><span className="text-tone-success-fg">+{f.added}</span><span className="text-tone-danger-fg">{MINUS}{f.removed}</span></>}
          <Tooltip side="top" content={STATUS_WORD[f.status]}><span className={`w-3 text-center font-mono font-semibold ${mark.cls}`}>{mark.letter}<span className="sr-only"> {STATUS_LABEL[f.status]}</span></span></Tooltip>
        </span>
      </button>
      <IconButton label={`Undo ${f.path}`} side="top" disabled={disabled || busy} onClick={onUndo} className="[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/file:opacity-100 focus-visible:opacity-100">
        {busy ? <LoaderCircle aria-hidden className="animate-spin" /> : <Undo2 aria-hidden />}
      </IconButton>
    </li>
  );
}

function EntryCard({ e, part, focused, undo, onView }: { e: ChangeEntry; /** Its reply has more entries than this one. */ part: boolean; focused: boolean; undo: ReturnType<typeof useUndo>; onView: (path: string) => void }) {
  const open = e.state === "open";
  const untracked = e.state === "untracked";
  const stats = pillText(e);
  const undoLabel = part && e.kind === "turn" ? UNDO_PART_LABEL : UNDO_ALL_LABEL[e.kind];
  return (
    <section id={`change-${e.id}`} aria-label={`${KIND_LABEL[e.kind]}, ${fmtRelative(e.at, Date.now())}`} className={`overflow-hidden rounded-[10px] border bg-card ${focused ? "ring-2 ring-ring" : ""}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 pr-1.5 pl-3">
        <h3 className="flex min-w-0 flex-1 flex-col text-[13px] font-medium">
          <span className="truncate">{open && e.kind === "manual" ? "Your edits (saving…)" : (e.label ?? KIND_LABEL[e.kind])}</span>
          <span className="text-xs font-normal text-muted-foreground">{fmtRelative(e.at, Date.now())}{stats && <> · {stats}</>}</span>
        </h3>
        {!open && !untracked && e.files.length > 0 && (
          <Button size="xs" variant="ghost" className="h-7 text-muted-foreground hover:text-foreground max-sm:min-h-11" disabled={undo.busy !== null} onClick={() => undo.ask(e, undefined, undoLabel)}>
            {undo.busy === `${e.id}:` ? <LoaderCircle aria-hidden className="animate-spin" /> : <Undo2 aria-hidden />}{undoLabel}
          </Button>
        )}
      </header>
      {open && <p className="flex items-center gap-2 px-3 pb-2 text-xs text-muted-foreground"><LoaderCircle aria-hidden className="size-3.5 animate-spin" />{e.kind === "manual" ? "Your edits are still being saved. You can undo them in a moment." : "Claude is still working on this. You can undo it when it finishes."}</p>}
      {untracked && <p className="px-3 pb-2 text-xs text-muted-foreground">{UNTRACKED_REPLY_NOTE}, so it can't be undone.</p>}
      {!open && !untracked && (e.files.length === 0 ? <p className="px-3 pb-2 text-xs text-muted-foreground">No files changed.</p> : (
        <ul aria-label="Changed files" className="border-t">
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

  const confirmUndo = (
    <ConfirmDialog open={undo.asking !== null} destructive title={undo.asking?.title ?? "Undo?"} body={undo.asking?.body ?? ""} confirmLabel="Undo changes" cancelLabel="Keep them"
      onConfirm={() => { undo.confirm(); setViewing(null); }} onCancel={undo.dismissAsk} />
  );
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
  if (error) return <Notice icon="warn" title="Changes can't be shown right now" body={error} action={<Button size="sm" variant="outline" onClick={state.reload}>Try again</Button>} />;
  if (!list) return <div className="flex flex-col gap-3 p-3">{[0, 1, 2].map((i) => <Skeleton key={i} label="Loading changes…" rows={3} className="rounded-[10px] border" />)}</div>;
  if (!list.available) return <GitMissing guidance={list.guidance} />;
  if (list.entries.length === 0) return <Notice icon="history" title="No changes yet" body="When Claude edits your files, each reply shows up here. You can look at what changed and undo it." />;
  const first = undo.pending?.conflicts.slice(0, SHOWN_CONFLICTS) ?? [];
  const more = (undo.pending?.conflicts.length ?? 0) - first.length;
  const fileCount = new Set(list.entries.flatMap((e) => e.files.map((f) => f.path))).size;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <p className="sticky top-0 z-10 border-b bg-background/95 px-3 py-2 text-xs text-muted-foreground backdrop-blur">
        {list.entries.length === 1 ? "1 change" : `${list.entries.length} changes`} · {fileCount === 1 ? "1 file" : `${fileCount} files`}{list.next ? " so far" : ""}
      </p>
      {undo.message && <p role={undo.message.ok ? "status" : "alert"} className={`m-3 mb-0 rounded-lg border px-3 py-2 text-[13px] ${undo.message.ok ? "border-border bg-muted text-muted-foreground" : "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg"}`}>{undo.message.text}</p>}
      <div className="flex flex-col gap-2 p-3">
        {groupByReply(list.entries).map((g) => (
          <div key={g.key} className="flex flex-col gap-2">
            {g.entries.map((e) => <EntryCard key={e.id} e={e} part={g.entries.filter(isWork).length > 1} focused={focusEntry === e.id} undo={undo} onView={(path) => setViewing({ entry: e, path })} />)}
          </div>
        ))}
        {list.next && <Button variant="outline" size="sm" onClick={state.loadMore}>Show older changes</Button>}
      </div>
      <ConfirmDialog
        open={undo.pending !== null}
        destructive
        title="Some files changed after Claude edited them"
        body={<>
          <p>Undoing now would replace your newer edits in:</p>
          <ul className="my-2 list-disc pl-5 font-mono text-xs">{first.map((c) => <li key={c} className="[overflow-wrap:anywhere]">{c}</li>)}</ul>
          {more > 0 && <p>and {more} more.</p>}
        </>}
        confirmLabel="Undo anyway"
        busy={undo.busy !== null}
        onConfirm={() => undo.pending && void undo.run(undo.pending.entryId, undo.pending.path, true)}
        onCancel={undo.cancel}
      />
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
