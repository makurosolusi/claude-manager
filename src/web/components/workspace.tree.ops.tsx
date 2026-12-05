import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { UNTRACKED_OP_NOTE } from "@/lib/workspace.changes.ts";
import { baseName, fileOp, FilesError, joinPath, parentOf, whyFailed, type TreeItem } from "@/lib/workspace.files.ts";
import { FILE_MAX_BYTES, uploadFile } from "@/lib/workspace.attach.ts";

const MB = 1024 * 1024;

/** What the owner is being asked: a name for something new, a new name, or a yes before deleting one item or a selection. */
export type Ask = { kind: "file" | "folder"; dir: string } | { kind: "rename"; item: TreeItem } | { kind: "delete"; items: TreeItem[] };

/** The items to delete: an item inside a folder that is also being deleted goes with it. */
export const topLevel = (items: readonly TreeItem[]): TreeItem[] => items.filter((i) => !items.some((o) => o !== i && o.kind === "dir" && i.path.startsWith(`${o.path}/`)));

/** A small native dialog with one text field; the error stays inside it so the owner can fix the name and retry. */
function NameDialog({ title, label, initial, confirmLabel, error, busy, onSubmit, onCancel }: { title: string; label: string; initial: string; confirmLabel: string; error: string | null; busy: boolean; onSubmit: (name: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [name, setName] = useState(initial);
  useEffect(() => {
    ref.current?.showModal();
    input.current?.focus();
    // Rename starts with the name selected, without the extension, as file managers do.
    const dot = initial.lastIndexOf(".");
    input.current?.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) onSubmit(name.trim()); };
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }} className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <h2 id={`${id}-t`} className="text-base font-semibold">{title}</h2>
        <label className="flex flex-col gap-1 text-sm">
          <span>{label}</span>
          <input ref={input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-e` : undefined}
            className="h-11 rounded-md border border-input bg-transparent px-3 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-9 sm:text-sm dark:bg-input/30" />
        </label>
        {error && <p id={`${id}-e`} role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button type="submit" disabled={busy || !name.trim()}>{busy ? "Working…" : confirmLabel}</Button>
        </div>
      </form>
    </dialog>
  );
}

const reasonOf = (e: unknown, name: string): string =>
  e instanceof FilesError && e.code === "exists" ? `"${name}" already exists here. Pick another name.` : e instanceof FilesError && e.status === 400 ? "That name can't be used. Try letters, numbers, dashes and dots." : whyFailed(e);

interface OpsProps {
  root: string;
  /** Re-reads a folder after a change inside it. */
  refresh: (dir: string) => void;
  expand: (dir: string, on: boolean) => void;
  onOpenFile: (path: string) => void;
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
}

/** The dialogs of the tree (new file or folder, rename, delete) and the call each one makes. `ask` opens one; `note` holds the "Undo isn't available" sentence. */
export function useTreeOps({ root, refresh, expand, onOpenFile, onRenamed, onDeleted }: OpsProps) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const close = () => { setAsk(null); setError(null); };

  const run = async (name: string, op: () => Promise<{ tracked: boolean }>, after: () => void) => {
    setBusy(true);
    setError(null);
    try {
      const r = await op();
      setNote(r.tracked ? null : UNTRACKED_OP_NOTE);
      close();
      after();
    } catch (e) {
      setError(reasonOf(e, name));
    } finally {
      setBusy(false);
    }
  };
  const submit = (name: string) => {
    if (!ask || ask.kind === "delete") return;
    if (name.includes("/")) { setError("A name can't contain a slash."); return; }
    if (ask.kind === "rename") {
      const from = ask.item.path;
      const to = joinPath(parentOf(from), name);
      void run(name, () => fileOp(root, { op: "rename", from, to }), () => { refresh(parentOf(from)); onRenamed(from, to); });
      return;
    }
    const path = joinPath(ask.dir, name);
    void run(name, async () => ({ tracked: (await fileOp(root, ask.kind === "file" ? { op: "create", path, text: "" } : { op: "mkdir", path })).tracked !== false }), () => {
      refresh(ask.dir);
      expand(ask.dir, true);
      if (ask.kind === "file") onOpenFile(path);
    });
  };
  const confirmDelete = () => {
    if (ask?.kind !== "delete") return;
    const items = topLevel(ask.items);
    // One at a time; each finished delete updates the tree at once, so a later failure leaves the tree true to disk.
    void run(baseName(items[0]?.path ?? ""), async () => {
      let tracked = true;
      for (const { path } of items) {
        const r = await fileOp(root, { op: "delete", path, confirm: true }).catch((e: unknown) => { throw new Error(`Could not delete ${path}: ${whyFailed(e)}`); });
        tracked &&= r.tracked !== false;
        refresh(parentOf(path));
        onDeleted(path);
      }
      return { tracked };
    }, () => {});
  };
  const del = ask?.kind === "delete" ? ask.items : [];
  const one = del.length === 1 ? del[0] : undefined;

  const dialogs = (
    <>
      {ask && ask.kind !== "delete" && (
        <NameDialog
          key={ask.kind === "rename" ? ask.item.path : `${ask.kind}:${ask.dir}`}
          title={ask.kind === "rename" ? `Rename "${ask.item.name}"` : ask.kind === "file" ? "New file" : "New folder"}
          label={ask.kind === "folder" ? "Folder name" : "File name"}
          initial={ask.kind === "rename" ? ask.item.name : ""}
          confirmLabel={ask.kind === "rename" ? "Rename" : "Create"}
          error={error} busy={busy} onSubmit={submit} onCancel={close}
        />
      )}
      <ConfirmDialog
        open={ask?.kind === "delete"}
        destructive
        title={one ? `Delete "${one.name}"?` : del.length ? `Delete ${del.length} items?` : "Delete"}
        body={<>
          {one ? (one.kind === "dir" ? "This deletes the folder and everything inside it." : "This deletes the file.") : "This deletes the selected files, and everything inside the selected folders."} If Claude's Undo history is on, you can bring it back from the Changes tab.
          {error && <span role="alert" className="mt-2 block text-tone-danger-fg">{error}</span>}
        </>}
        confirmLabel="Delete" busy={busy} onConfirm={confirmDelete} onCancel={close}
      />
    </>
  );
  return { ask: (a: Ask) => { setError(null); setAsk(a); }, dialogs, note, say: setNote, dismissNote: () => setNote(null) };
}

export interface UploadItem { key: string; name: string; progress: number; error?: string }

/** Uploads dropped or picked files into a folder, one progress row each; `onDone` fires once per finished file so the folder can refresh. */
export function useUploads(root: string, onDone: (dir: string, name: string) => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const seq = useRef(0);
  const patch = (key: string, p: Partial<UploadItem>) => setItems((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const add = async (files: readonly File[], dir: string) => {
    const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
    for (const file of files) {
      const key = `u${++seq.current}`;
      const tooBig = file.size > FILE_MAX_BYTES;
      setItems((l) => [...l, { key, name: file.name, progress: 0, ...(tooBig ? { error: `${file.name} is over ${FILE_MAX_BYTES / MB} MB.` } : {}) }]);
      if (tooBig) continue;
      uploadFile(file, { rootId: root, dir }, token, (progress) => patch(key, { progress })).then(
        () => { patch(key, { progress: 100 }); onDone(dir, file.name); setTimeout(() => setItems((l) => l.filter((x) => x.key !== key)), 2500); },
        (e: unknown) => patch(key, { error: whyFailed(e) }),
      );
    }
  };
  return { items, add, dismiss: (key: string) => setItems((l) => l.filter((x) => x.key !== key)) };
}
