import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { bringBack, deletedText, keepCopies, waitingNote, type Copies } from "@/lib/files.undo.ts";
import { untrackedOpNote } from "@/lib/workspace.changes.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { fileOp, FilesError, joinPath, parentOf, whyFailed, type TreeItem } from "@/lib/workspace.files.ts";
import { FILE_MAX_BYTES, uploadFile } from "@/lib/workspace.attach.ts";

const MB = 1024 * 1024;

const SAY = words(
  {
    summary: (deleted: number, failed: number, reasons: string) => `${deleted} deleted, ${failed} failed. ${reasons}`,
    cancel: "Cancel",
    working: "Working…",
    exists: (name: string) => `"${name}" already exists here. Pick another name.`,
    badName: "That name can't be used. Try letters, numbers, dashes and dots.",
    slash: "A name can't contain a slash.",
    deleteUnfinished: (n: number, why: string) => `Could not finish deleting ${n} ${n === 1 ? "item" : "items"}: ${why}`,
    notBack: (reasons: string) => `Not brought back. ${reasons}`,
    renameTitle: (name: string) => `Rename "${name}"`,
    newFile: "New file", newFolder: "New folder", folderName: "Folder name", fileName: "File name", rename: "Rename", create: "Create",
    deleteTitle: (name: string | null, n: number) => (name !== null ? `Delete "${name}"?` : n ? `Delete ${n} items?` : "Delete"),
    deleteBody: (what: "dir" | "file" | "many") =>
      `${what === "dir" ? "This deletes the folder and everything inside it." : what === "file" ? "This deletes the file." : "This deletes the selected files, and everything inside the selected folders."} Some of it may not come back. What can is in the Changes tab.`,
    del: "Delete",
    undo: "Undo",
    tooBig: (name: string, mb: number) => `${name} is over ${mb} MB.`,
    unconfirmed: (name: string) => `The dashboard did not confirm where ${name} was saved.`,
    uploads: "Uploads",
    dismiss: "Dismiss",
    uploading: (name: string) => `Uploading ${name}`,
    waiting: "Connection lost. Trying again…",
  },
  {
    summary: (deleted, failed, reasons) => `${fmtInt(deleted)} dihapus, ${fmtInt(failed)} gagal. ${reasons}`,
    cancel: "Tidak jadi",
    working: "Memproses…",
    exists: (name) => `"${name}" sudah ada di sini. Pakai nama lain.`,
    badName: "Nama itu tidak bisa dipakai. Coba huruf, angka, tanda hubung, dan titik.",
    slash: "Nama tidak boleh berisi garis miring.",
    deleteUnfinished: (n, why) => `Penghapusan ${fmtInt(n)} item tidak selesai: ${why}`,
    notBack: (reasons) => `Tidak bisa dikembalikan. ${reasons}`,
    renameTitle: (name) => `Ganti nama "${name}"`,
    newFile: "File baru", newFolder: "Folder baru", folderName: "Nama folder", fileName: "Nama file", rename: "Ganti nama", create: "Buat",
    deleteTitle: (name, n) => (name !== null ? `Hapus "${name}"?` : n ? `Hapus ${fmtInt(n)} item?` : "Hapus"),
    deleteBody: (what) =>
      `${what === "dir" ? "Folder ini beserta seluruh isinya akan dihapus." : what === "file" ? "File ini akan dihapus." : "File yang dipilih dan seluruh isi folder yang dipilih akan dihapus."} Sebagian mungkin tidak bisa dikembalikan. Yang bisa ada di tab Changes.`,
    del: "Hapus",
    undo: "Batalkan",
    tooBig: (name, mb) => `${name} lebih dari ${fmtInt(mb)} MB.`,
    unconfirmed: (name) => `Dashboard tidak mengonfirmasi di mana ${name} disimpan.`,
    uploads: "Upload",
    dismiss: "Tutup",
    uploading: (name) => `Meng-upload ${name}`,
    waiting: "Koneksi putus. Dicoba lagi…",
  },
);

/** What the owner is being asked: a name for something new, a new name, or a yes before deleting one item or a selection. */
export type Ask = { kind: "file" | "folder"; dir: string } | { kind: "rename"; item: TreeItem } | { kind: "delete"; items: TreeItem[] };

/** The items to delete: an item inside a folder that is also being deleted goes with it. */
export const topLevel = (items: readonly TreeItem[]): TreeItem[] => items.filter((i) => !items.some((o) => o !== i && o.kind === "dir" && i.path.startsWith(`${o.path}/`)));

/** Runs `fn` with `setBusy(true)`, and always sets it back to false, whether `fn` resolves or throws. */
export async function withBusy<T>(setBusy: (on: boolean) => void, fn: () => Promise<T>): Promise<T> {
  setBusy(true);
  try {
    return await fn();
  } finally {
    setBusy(false);
  }
}

export interface DeleteOutcome { deleted: TreeItem[]; failed: { item: TreeItem; reason: string }[]; /** False when any finished delete had no Undo history. */ tracked: boolean }

/** Deletes each item in turn, going on past a failure; `onDone` runs after each success so the tree follows the disk. */
export async function deleteEach(items: readonly TreeItem[], del: (path: string) => Promise<{ tracked?: boolean }>, onDone: (item: TreeItem) => void): Promise<DeleteOutcome> {
  const out: DeleteOutcome = { deleted: [], failed: [], tracked: true };
  for (const item of topLevel(items)) {
    try {
      const r = await del(item.path);
      out.tracked &&= r.tracked !== false;
      out.deleted.push(item);
      onDone(item);
    } catch (e) {
      out.failed.push({ item, reason: whyFailed(e) });
    }
  }
  return out;
}

/** What the delete dialog says after a failure: the reason alone for one item, else "N deleted, M failed" and each reason. */
export function deleteSummary(o: DeleteOutcome): string {
  if (o.deleted.length === 0 && o.failed.length === 1) return o.failed[0]!.reason;
  return SAY().summary(o.deleted.length, o.failed.length, o.failed.map((f) => `${f.item.name}: ${f.reason}`).join(" "));
}

/** A small native dialog with one text field; the error stays inside it so the owner can fix the name and retry. */
function NameDialog({ title, label, initial, confirmLabel, error, busy, onSubmit, onCancel }: { title: string; label: string; initial: string; confirmLabel: string; error: string | null; busy: boolean; onSubmit: (name: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [name, setName] = useState(initial);
  const t = SAY();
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
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{t.cancel}</Button>
          <Button type="submit" busy={busy && "write"} disabled={busy || !name.trim()}>{busy ? t.working : confirmLabel}</Button>
        </div>
      </form>
    </dialog>
  );
}

export const reasonOf = (e: unknown, name: string): string =>
  e instanceof FilesError && e.code === "exists" ? SAY().exists(name) : e instanceof FilesError && e.status === 400 ? SAY().badName : whyFailed(e);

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
  /** The last delete that can be undone, while its notice shows. */
  const [gone, setGone] = useState<{ items: TreeItem[]; copies: Copies } | null>(null);
  const closeGone = useCallback(() => setGone(null), []);
  const close = () => { setAsk(null); setError(null); };

  const run = async (name: string, op: () => Promise<{ tracked: boolean }>, after: () => void) => {
    setBusy(true);
    setError(null);
    try {
      const r = await op();
      setNote(r.tracked ? null : untrackedOpNote());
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
    if (name.includes("/")) { setError(SAY().slash); return; }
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
  /** Deletes `items`; `copies` (a delete that can be undone) offers Undo. On a failure the dialog opens or stays with only the items left, so Delete again retries just those. */
  const remove = async (items: TreeItem[], copies: Copies | null) => {
    setError(null);
    try {
      const o = await withBusy(setBusy, () => deleteEach(items, (path) => fileOp(root, { op: "delete", path, confirm: true }), ({ path }) => { refresh(parentOf(path)); onDeleted(path); }));
      if (o.deleted.length) {
        if (copies) setGone({ items: o.deleted, copies });
        else setNote(o.tracked ? null : untrackedOpNote());
      }
      if (o.failed.length === 0) { close(); return; }
      setAsk({ kind: "delete", items: o.failed.map((f) => f.item) });
      setError(deleteSummary(o));
    } catch (e) {
      // deleteEach catches each delete; this is the tree update after one failing. The dialog stays so the owner can retry.
      setError(SAY().deleteUnfinished(items.length, whyFailed(e)));
    }
  };
  /** Delete: at once with Undo when every item can come back, else it asks first. */
  const askDelete = async (items: TreeItem[]) => {
    if (busy) return;
    const copies = await withBusy(setBusy, () => keepCopies(root, topLevel(items)));
    if (copies) await remove(items, copies);
    else setAsk({ kind: "delete", items });
  };
  const undoDelete = async ({ items, copies }: NonNullable<typeof gone>) => {
    const failed: string[] = [];
    for (const item of items) {
      const onWaiting = (waiting: boolean) => setNote((n) => waitingNote(n, item.name, waiting));
      try { await bringBack(root, item, copies, undefined, onWaiting); } catch (e) { failed.push(`${item.name}: ${whyFailed(e)}`); }
      refresh(parentOf(item.path));
    }
    if (failed.length) setNote(SAY().notBack(failed.join(" ")));
  };
  const del = ask?.kind === "delete" ? ask.items : [];
  const one = del.length === 1 ? del[0] : undefined;
  const t = SAY();

  const dialogs = (
    <>
      {ask && ask.kind !== "delete" && (
        <NameDialog
          key={ask.kind === "rename" ? ask.item.path : `${ask.kind}:${ask.dir}`}
          title={ask.kind === "rename" ? t.renameTitle(ask.item.name) : ask.kind === "file" ? t.newFile : t.newFolder}
          label={ask.kind === "folder" ? t.folderName : t.fileName}
          initial={ask.kind === "rename" ? ask.item.name : ""}
          confirmLabel={ask.kind === "rename" ? t.rename : t.create}
          error={error} busy={busy} onSubmit={submit} onCancel={close}
        />
      )}
      <ConfirmDialog
        open={ask?.kind === "delete"}
        destructive
        title={t.deleteTitle(one ? one.name : null, del.length)}
        body={<>
          {t.deleteBody(one ? (one.kind === "dir" ? "dir" : "file") : "many")}
          {error &&<span role="alert" className="mt-2 block text-tone-danger-fg">{error}</span>}
        </>}
        confirmLabel={t.del} cancelLabel={t.cancel} busy={busy} onConfirm={() => void remove(del, null)} onCancel={close}
      />
      {gone && <Toast key={gone.items[0]!.path} tone="success" onClose={closeGone} action={{ label: t.undo,onClick: () => void undoDelete(gone) }}>{deletedText(gone.items)}</Toast>}
    </>
  );
  return { ask: (a: Ask) => { setError(null); if (a.kind === "delete") void askDelete(a.items); else setAsk(a); }, dialogs, note, say: setNote, dismissNote: () => setNote(null) };
}

export interface UploadItem { key: string; name: string; progress: number; waiting?: boolean; error?: string }

/** Uploads dropped or picked files into a folder, one progress row each; `onDone` fires once per file the server confirms written, with the
 *  folder it really landed in and its path there (a taken name gets " (1)"), so that folder refreshes. */
export function useUploads(root: string, onDone: (dir: string, path: string) => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const seq = useRef(0);
  const patch = (key: string, p: Partial<UploadItem>) => setItems((l) => l.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const add = async (files: readonly File[], dir: string) => {
    const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
    for (const file of files) {
      const key = `u${++seq.current}`;
      const tooBig = file.size > FILE_MAX_BYTES;
      setItems((l) => [...l, { key, name: file.name, progress: 0, ...(tooBig ? { error: SAY().tooBig(file.name, FILE_MAX_BYTES / MB) } : {}) }]);
      if (tooBig) continue;
      uploadFile(file, { rootId: root, dir }, token, (progress) => patch(key, { progress }), { onWaiting: (waiting) => patch(key, { waiting }) }).then(
        ({ path }) => {
          if (!path) { patch(key, { error: SAY().unconfirmed(file.name) }); return; }
          patch(key, { progress: 100 });
          onDone(parentOf(path), path);
          setTimeout(() => setItems((l) => l.filter((x) => x.key !== key)), 2500);
        },
        (e: unknown) => patch(key, { error: whyFailed(e) }),
      );
    }
  };
  return { items, add, dismiss: (key: string) => setItems((l) => l.filter((x) => x.key !== key)) };
}

const FOCUS = "focus-ring-inset";

/** One progress row per upload; a failed one shows its error and Dismiss. */
export function UploadList({ items, onDismiss }: { items: readonly UploadItem[]; onDismiss: (key: string) => void }) {
  if (items.length === 0) return null;
  const t = SAY();
  return (
    <ul aria-label={t.uploads}className="flex flex-col gap-1.5 border-b px-3 py-2">
      {items.map((u) => (
        <li key={u.key} className="flex flex-col gap-1 text-xs">
          <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{u.name}</span>{u.error ? <button type="button" onClick={() => onDismiss(u.key)} className={`underline ${FOCUS}`}>{t.dismiss}</button> : <span className="text-muted-foreground tabular-nums">{u.progress}%</span>}</div>
          {u.error ? <span role="alert" className="text-tone-danger-fg">{u.error}</span> : <div role="progressbar" aria-label={t.uploading(u.name)} aria-valuenow={u.progress} aria-valuemin={0} aria-valuemax={100} className="h-1 overflow-hidden rounded bg-muted"><div className="h-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${u.progress}%` }} /></div>}
          {!u.error && u.waiting && <span role="status" className="text-muted-foreground">{t.waiting}</span>}
        </li>
      ))}
    </ul>
  );
}
