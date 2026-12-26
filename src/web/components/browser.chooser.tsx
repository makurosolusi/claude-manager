import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    none: "Pick at least one file.", one: "The page takes one file.", many: (max: number) => `Too many files. The most is ${max}.`,
    big: (mb: number) => `Too big. The files together can be at most ${mb} MB.`,
    unreachable: (why: string) => `Could not reach the server (${why}).`, failed: (status: number) => `The upload failed (${status}).`,
    wantsFile: "The page wants a file", wants: (multiple: boolean) => `The page wants ${multiple ? "files" : "a file"}`,
    choose: (multiple: boolean) => `Choose ${multiple ? "files" : "a file"} from your computer, or drop ${multiple ? "them" : "it"} here.`,
    files: "Files", uploading: "Uploading…", cancel: "Cancel", chooseFiles: "Choose files…", offline: "Not connected. Try again in a moment.",
  },
  {
    none: "Pilih minimal satu file.", one: "Halaman ini hanya menerima satu file.", many: (max) => `File terlalu banyak. Paling banyak ${max}.`,
    big: (mb) => `Terlalu besar. Total semua file paling besar ${mb} MB.`,
    unreachable: (why) => `Server tidak bisa dihubungi (${why}).`, failed: (status) => `Upload gagal (${status}).`,
    wantsFile: "Halaman meminta file", wants: () => "Halaman meminta file",
    choose: () => "Pilih file dari komputer Anda, atau jatuhkan di sini.",
    files: "File", uploading: "Meng-upload…", cancel: "Tidak jadi", chooseFiles: "Pilih file…", offline: "Belum tersambung. Coba lagi sebentar lagi.",
  },
);

/** The most files and bytes (all together) one answer may carry; the server refuses more. */
export const CHOOSER_MAX_FILES = 20;
export const CHOOSER_MAX_BYTES = 50 * 1024 * 1024;

/** Why these files cannot go to the page, or null when they can. */
export function chooserProblem(files: readonly Pick<File, "size">[], multiple: boolean): string | null {
  const t = SAY();
  if (files.length === 0) return t.none;
  if (!multiple && files.length > 1) return t.one;
  if (files.length > CHOOSER_MAX_FILES) return t.many(CHOOSER_MAX_FILES);
  if (files.reduce((n, f) => n + f.size, 0) > CHOOSER_MAX_BYTES) return t.big(CHOOSER_MAX_BYTES / 1024 / 1024);
  return null;
}

/** Sends the files to the page's open chooser (multipart, field "files"); throws a plain message when it did not work. */
export async function uploadFiles(id: string, files: readonly File[], doFetch: typeof fetch = fetch): Promise<void> {
  const body = new FormData();
  for (const f of files) body.append("files", f, f.name);
  const path = `/api/browser/sessions/${encodeURIComponent(id)}/upload`;
  const token = (getSession() ?? (await loadSession())).token;
  let res: Response;
  try {
    res = await doFetch(path, { method: "POST", headers: token ? { "X-CM-Token": token } : {}, body });
  } catch (err) {
    throw new Error(SAY().unreachable((err as Error).message), { cause: err });
  }
  const answer = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
  if (!res.ok || answer?.ok === false) throw new Error(answer?.error || SAY().failed(res.status));
}

export interface ChooserViewProps {
  multiple: boolean;
  /** True while the upload runs. */
  busy: boolean;
  error: string | null;
  onFiles: (files: File[]) => void;
  onCancel: () => void;
}

/** The box that asks for files: Choose files opens the computer's picker, a drop works too. */
export function ChooserView({ multiple, busy, error, onFiles, onCancel }: ChooserViewProps) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!busy) onFiles([...e.dataTransfer.files]);
  };
  const t = SAY();
  return (
    <div role="alertdialog" aria-modal="true" aria-label={t.wantsFile} className="absolute inset-0 z-10 flex items-center justify-center bg-black/60 p-4">
      <div
        data-testid="chooser-box"
        className={`flex w-full max-w-sm flex-col gap-3 rounded-lg border bg-neutral-900 p-4 text-sm text-white shadow-lg ${over ? "border-white" : "border-white/20"}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <h3 className="text-xs font-semibold text-white/70">{t.wants(multiple)}</h3>
        <p className="text-white/80">{t.choose(multiple)}</p>
        <input ref={input} type="file" multiple={multiple} hidden aria-label={t.files}onChange={(e) => { onFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
        {busy && <p role="status" className="text-xs text-white/70">{t.uploading}</p>}
        {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} className="bg-transparent text-white hover:bg-white/10" onClick={onCancel}>{t.cancel}</Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => input.current?.click()}>{t.chooseFiles}</Button>
        </div>
      </div>
    </div>
  );
}

export interface FileChooserProps {
  feed: BrowserFeed | null;
  id: string;
  /** Without control the box stays hidden: the server only sends the chooser to the viewer in control. */
  enabled: boolean;
  /** Tests pass a fake upload. */
  upload?: (id: string, files: File[]) => Promise<void>;
}

/** Opens when the page asks for files, uploads the owner's choice, and closes on the server's `closed` or after Cancel. */
export function FileChooser({ feed, id, enabled, upload = uploadFiles }: FileChooserProps) {
  const [multiple, setMultiple] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const clear = () => { setMultiple(null); setBusy(false); setError(null); };
    clear();
    const off = feed?.on("chooser", (c) => {
      if (c.id !== id) return;
      if ("closed" in c) return clear();
      setMultiple(c.multiple);
      setError(null);
    });
    return () => off?.();
  }, [feed, id]);
  if (multiple === null || !enabled) return null;
  const onFiles = (files: File[]) => {
    const problem = chooserProblem(files, multiple);
    if (problem) return setError(problem);
    setError(null);
    setBusy(true);
    // On success the server answers with {closed:true}; on failure the box stays so the owner can retry or Cancel.
    upload(id, files).catch((err: Error) => setError(err.message)).finally(() => setBusy(false));
  };
  const cancel = () => {
    if (feed?.cancelChooser(id) === false) return setError(SAY().offline);
    setMultiple(null);
  };
  return <ChooserView multiple={multiple} busy={busy} error={error} onFiles={onFiles} onCancel={cancel} />;
}
