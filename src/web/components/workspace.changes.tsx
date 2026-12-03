import { useEffect, useState } from "react";
import { History, LoaderCircle, Terminal, TriangleAlert, Undo2 } from "lucide-react";
import type { ChangeEntry, ChangedFile } from "../../host/shadow.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DiffView } from "@/components/workspace.changes.diff.tsx";
import { fmtRelative } from "@/lib/format.ts";
import { groupByReply, pillText, undoChange, UNTRACKED_REPLY_NOTE, type ChangesState } from "@/lib/workspace.changes.ts";
import { FilesError, whyFailed } from "@/lib/workspace.files.ts";

const MINUS = "−";
const STATUS_LABEL: Record<ChangedFile["status"], string> = { added: "New", modified: "Edited", deleted: "Deleted" };
const KIND_LABEL: Record<ChangeEntry["kind"], string> = { turn: "Claude's reply", worker: "Background helper", manual: "Your edit", undo: "Undo" };
/** The whole-entry Undo button: a reply, a helper's work, one of your own saves, or an earlier undo. */
const UNDO_ALL_LABEL: Record<ChangeEntry["kind"], string> = { turn: "Undo reply", worker: "Undo helper's changes", manual: "Undo this change", undo: "Undo the undo" };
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

/** Undo for a file or a whole reply; files changed since are listed and only replaced after "Undo anyway". */
function useUndo(root: string, onEntry: (e: ChangeEntry) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const run = async (entryId: string, path?: string, force?: boolean) => {
    setBusy(`${entryId}:${path ?? ""}`);
    setMessage({ ok: true, text: "Undoing... this can take a while in a big project." });
    try {
      const r = await undoChange(root, { entryId, ...(path ? { path } : {}), ...(force ? { force } : {}) });
      if (r.conflicts.length > 0 && !r.entry) { setMessage(null); setPending({ entryId, path, conflicts: r.conflicts }); return; }
      if (r.entry) onEntry(r.entry);
      setPending(null);
      setMessage({ ok: true, text: r.undone.length === 1 ? "Undid 1 file." : `Undid ${r.undone.length} files.` });
    } catch (e) {
      const conflicts = e instanceof FilesError && e.code === "changed-since" && Array.isArray(e.body.conflicts) ? (e.body.conflicts as string[]) : null;
      if (conflicts) { setMessage(null); setPending({ entryId, path, conflicts }); }
      else setMessage({ ok: false, text: undoReason(e) });
    } finally {
      setBusy(null);
    }
  };
  return { busy, pending, message, run, cancel: () => setPending(null) };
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
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t px-3 py-1.5 text-sm first:border-t-0">
      <span className="w-14 shrink-0 text-xs text-muted-foreground">{STATUS_LABEL[f.status]}</span>
      <span className="min-w-0 flex-[1_1_8rem] truncate" title={f.path}>{f.path}</span>
      {!f.binary && <span className="shrink-0 text-xs"><span className="text-tone-success-fg">+{f.added}</span> <span className="text-tone-danger-fg">{MINUS}{f.removed}</span></span>}
      <span className="ml-auto flex gap-1">
        <Button size="sm" variant="ghost" onClick={onView} aria-label={`View changes in ${f.path}`}>View</Button>
        <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={onUndo} aria-label={`Undo ${f.path}`}>{busy ? <LoaderCircle aria-hidden className="animate-spin" /> : <Undo2 aria-hidden />}Undo</Button>
      </span>
    </li>
  );
}

function EntryCard({ e, focused, undo, onView }: { e: ChangeEntry; focused: boolean; undo: ReturnType<typeof useUndo>; onView: (path: string) => void }) {
  const open = e.state === "open";
  const untracked = e.state === "untracked";
  const stats = pillText(e);
  return (
    <section id={`change-${e.id}`} aria-label={`${KIND_LABEL[e.kind]}, ${fmtRelative(e.at, Date.now())}`} className={`rounded-xl border bg-card ${focused ? "ring-2 ring-ring" : ""}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
        <h3 className="min-w-0 flex-1 text-sm font-medium">{e.label ?? KIND_LABEL[e.kind]}<span className="ml-2 text-xs font-normal text-muted-foreground">{fmtRelative(e.at, Date.now())}</span></h3>
        {!open && !untracked && e.files.length > 0 && (
          <Button size="sm" variant="outline" disabled={undo.busy !== null} onClick={() => void undo.run(e.id)}>
            {undo.busy === `${e.id}:` ? <LoaderCircle aria-hidden className="animate-spin" /> : <Undo2 aria-hidden />}{UNDO_ALL_LABEL[e.kind]}
          </Button>
        )}
      </header>
      {open && <p className="flex items-center gap-2 px-3 pb-2 text-xs text-muted-foreground"><LoaderCircle aria-hidden className="size-3.5 animate-spin" />Claude is still working on this. You can undo it when it finishes.</p>}
      {untracked && <p className="px-3 pb-2 text-xs text-muted-foreground">{UNTRACKED_REPLY_NOTE}, so it can't be undone.</p>}
      {!open && !untracked && (e.files.length === 0 ? <p className="px-3 pb-2 text-xs text-muted-foreground">No files changed.</p> : (
        <>
          {stats && <p className="px-3 pb-1 text-xs text-muted-foreground">{stats}</p>}
          <ul aria-label="Changed files" className="border-t">
            {e.files.map((f) => <FileRow key={f.path} f={f} disabled={undo.busy !== null} busy={undo.busy === `${e.id}:${f.path}`} onView={() => onView(f.path)} onUndo={() => void undo.run(e.id, f.path)} />)}
          </ul>
        </>
      ))}
    </section>
  );
}

/** The Changes tab: replies newest first with their files, a diff for each file, Undo per file or reply, and a plain card when git is missing. */
export function ChangesTab({ root, state, focusEntry }: { root: string; state: ChangesState; focusEntry: string | null }) {
  const [viewing, setViewing] = useState<{ entry: ChangeEntry; path: string } | null>(null);
  const undo = useUndo(root, state.upsert);
  useEffect(() => { if (focusEntry) document.getElementById(`change-${focusEntry}`)?.scrollIntoView({ block: "nearest" }); }, [focusEntry, state.entries.length]);

  if (viewing) {
    const entry = state.entries.find((e) => e.id === viewing.entry.id) ?? viewing.entry;
    return <DiffView root={root} entry={entry} path={viewing.path} undoable={entry.state === "done"} onBack={() => setViewing(null)} onUndo={() => { void undo.run(entry.id, viewing.path); setViewing(null); }} />;
  }
  const { list, error } = state;
  if (error) return <Notice icon="warn" title="Changes can't be shown right now" body={error} action={<Button size="sm" variant="outline" onClick={state.reload}>Try again</Button>} />;
  if (!list) return <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><LoaderCircle aria-hidden className="size-4 animate-spin" />Loading changes…</p>;
  if (!list.available) return <GitMissing guidance={list.guidance} />;
  if (list.entries.length === 0) return <Notice icon="history" title="No changes yet" body="When Claude edits your files, each reply shows up here. You can look at what changed and undo it." />;
  const first = undo.pending?.conflicts.slice(0, SHOWN_CONFLICTS) ?? [];
  const more = (undo.pending?.conflicts.length ?? 0) - first.length;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {undo.message && <p role={undo.message.ok ? "status" : "alert"} className={`m-3 mb-0 rounded-lg border px-3 py-2 text-sm ${undo.message.ok ? "border-tone-success-border bg-tone-success-bg text-tone-success-fg" : "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg"}`}>{undo.message.text}</p>}
      <div className="flex flex-col gap-3 p-3">
        {groupByReply(list.entries).map((g) => (
          <div key={g.key} className="flex flex-col gap-2">
            {g.entries.map((e) => <EntryCard key={e.id} e={e} focused={focusEntry === e.id} undo={undo} onView={(path) => setViewing({ entry: e, path })} />)}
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
    </div>
  );
}

function Notice({ icon, title, body, action }: { icon: "warn" | "history"; title: string; body: string; action?: React.ReactNode }) {
  const Icon = icon === "warn" ? TriangleAlert : History;
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <Icon aria-hidden className="size-8 text-muted-foreground" />
      <h3 className="text-sm font-medium">{title}</h3>
      <p className="max-w-xs text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  );
}
