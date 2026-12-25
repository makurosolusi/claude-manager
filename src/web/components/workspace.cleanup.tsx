import { useEffect, useId, useRef, useState } from "react";
import { Archive } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { CLEANUP_DAYS, cleanupPreview, previewText, type CleanupPreview } from "@/lib/workspace.chats.clean.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    unused: (n: number) => `Not used for ${n} days`, count: (n: number) => plural(n, "chat"), countFailed: (why: string) => `Could not count the chats: ${why}`, archiveFailed: (why: string) => `Could not archive the chats: ${why}`,
    title: (project: string | undefined) => `Archive older chats${project ? ` of ${project}` : ""}`, about: "Open and pinned chats stay. Archived brings the others back.", close: "Close",
  },
  {
    unused: (n) => `Tidak dipakai ${n} hari`, count: (n) => `${fmtInt(n)} chat`, countFailed: (why) => `Chat tidak bisa dihitung: ${why}`, archiveFailed: (why) => `Chat tidak bisa diarsipkan: ${why}`,
    title: (project) => `Archive chat lama${project ? ` di ${project}` : ""}`, about: "Chat yang terbuka dan disematkan tetap ada. Yang lain bisa dipulihkan dari Archive.", close: "Tutup",
  },
);

const ACTION = `flex min-h-9 w-full items-start gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-accent disabled:pointer-events-none disabled:opacity-50 max-sm:min-h-11 ${FOCUS}`;

/** The choices, one per idle window: how many chats it archives and the newest few by name. A click archives them (Undo follows). */
export function OlderChoices({ preview, names, busy, onPick }: { preview: CleanupPreview | null; names: Readonly<Record<string, string>>; busy: boolean; onPick: (days: number) => void }) {
  return (
    <div className="mt-3 flex flex-col gap-2">
      {CLEANUP_DAYS.map((n) => {
        const count = preview?.stale[String(n)];
        return (
          <button key={n} type="button" disabled={busy || !count} onClick={() => onPick(n)} className={ACTION}>
            <Archive aria-hidden className="mt-0.5 size-4 flex-none text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="flex gap-2"><span className="flex-1">{SAY().unused(n)}</span><span className="text-xs leading-5 text-muted-foreground tabular-nums">{count === undefined ? "…" : SAY().count(count)}</span></span>
              {preview && !!count && <span className="line-clamp-2 text-xs break-words text-muted-foreground">{previewText(preview, n, names)}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

interface Props { open: boolean; root: string | undefined; projectName: string | undefined; names: Readonly<Record<string, string>>; /** Archives the project's chats idle more than `days`. */ onArchive: (days: number) => Promise<unknown>; onClose: () => void }

/** "Archive older chats…": what each choice would archive, then one click. */
export function ArchiveOlderDialog({ open, root, projectName, names, onArchive, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [preview, setPreview] = useState<CleanupPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (open && d && !d.open) d.showModal();
    else if (!open && d?.open) d.close();
    if (!open || !root) return;
    let alive = true;
    setPreview(null); setError(null);
    cleanupPreview(root).then((p) => { if (alive) setPreview(p); }, (e: unknown) => { if (alive) setError(SAY().countFailed(whyOf(e))); });
    return () => { alive = false; };
  }, [open, root]);
  const pick = (days: number) => {
    setBusy(true);
    onArchive(days).then(onClose, (e: unknown) => setError(SAY().archiveFailed(whyOf(e)))).finally(() => setBusy(false));
  };
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
      <h2 id={`${id}-t`} className="text-base font-semibold">{SAY().title(projectName)}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{SAY().about}</p>
      <OlderChoices preview={preview} names={names} busy={busy} onPick={pick} />
      {error && <p role="alert" className="mt-2 text-xs text-tone-danger-fg">{error}</p>}
      <div className="mt-4 flex justify-end"><Button type="button" variant="outline" onClick={onClose} disabled={busy}>{SAY().close}</Button></div>
    </dialog>
  );
}
