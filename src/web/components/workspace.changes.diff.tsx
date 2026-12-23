import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Columns2, Rows2, Undo2 } from "lucide-react";
import type { ChangeDiff, ChangeEntry } from "../../host/shadow.types.ts";
import { Button } from "@/components/ui/button.tsx";
import type { DiffHandle } from "@/components/workspace.monaco.ts";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { IconButton, Skeleton } from "@/components/workspace.panel.ui.tsx";
import { getDiff } from "@/lib/workspace.changes.ts";
import { baseName, FilesError, parentOf, whyFailed } from "@/lib/workspace.files.ts";
import { loadMonaco } from "@/lib/workspace.monaco.load.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    status: { added: "New file", modified: "Edited", deleted: "Deleted" },
    working: "Claude is still working on this reply. The changes show up when it finishes.",
    diffLabel: (path: string) => `Changes in ${path}`,
    all: "All changes",
    side: "Side-by-side view",
    undoFile: "Undo file",
    loading: "Loading changes…",
    retry: "Try again",
    binary: "This is not a text file, so there is nothing to compare line by line.",
    tooLarge: "This file is too large to compare here (over 2 MB).",
  },
  {
    status: { added: "File baru", modified: "Diedit", deleted: "Dihapus" },
    working: "Claude masih mengerjakan balasan ini. Perubahannya muncul setelah selesai.",
    diffLabel: (path) => `Perubahan di ${path}`,
    all: "Semua perubahan",
    side: "Tampilan berdampingan",
    undoFile: "Batalkan perubahan file",
    loading: "Memuat perubahan…",
    retry: "Coba lagi",
    binary: "Ini bukan file teks, jadi tidak bisa dibandingkan per baris.",
    tooLarge: "File ini terlalu besar untuk dibandingkan di sini (lebih dari 2 MB).",
  },
);

interface Props { root: string; entry: ChangeEntry; path: string; undoable: boolean; sideBySide: boolean; onSideBySide: (on: boolean) => void; onBack: () => void; onUndo: () => void }

/** Before and after of one file in one entry, in the Monaco diff editor, inline or side by side (a plain sentence for binary and very large files). */
export function DiffView({ root, entry, path, undoable, sideBySide, onSideBySide, onBack, onUndo }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const handle = useRef<DiffHandle | null>(null);
  const split = useRef(sideBySide);
  split.current = sideBySide;
  const [diff, setDiff] = useState<ChangeDiff>();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    let mounted: DiffHandle | undefined;
    setDiff(undefined);
    setError(null);
    getDiff(root, entry.id, path).then(async (d) => {
      if (!alive) return;
      setDiff(d);
      if (d.binary || d.tooLarge) return;
      const m = await loadMonaco();
      if (alive && host.current) handle.current = mounted = m.mountDiff(host.current, { before: d.before ?? "", after: d.after ?? "", path, sideBySide: split.current, ariaLabel: SAY().diffLabel(path) });
    }).catch((e: unknown) => {
      if (alive) setError(e instanceof FilesError && e.code === "open" ? SAY().working : whyFailed(e));
    });
    return () => { alive = false; handle.current = null; mounted?.dispose(); };
  }, [root, entry.id, path, attempt]);
  useEffect(() => handle.current?.setSideBySide(sideBySide), [sideBySide]);
  const text = diff && !diff.binary && !diff.tooLarge;
  const t = SAY();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 flex-none items-center gap-1 border-b pr-1.5 pl-1">
        <IconButton label={t.all} onClick={onBack}><ArrowLeft aria-hidden /></IconButton>
        <h3 className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px]" title={path}>
          <FileIcon name={baseName(path)} /><span className="shrink-0 font-medium">{baseName(path)}</span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{parentOf(path)}</span>
          {diff && <span className="shrink-0 rounded bg-muted px-1.5 text-[11px] text-muted-foreground">{t.status[diff.status]}</span>}
        </h3>
        {text && <IconButton label={t.side}aria-pressed={sideBySide} onClick={() => onSideBySide(!sideBySide)}>{sideBySide ? <Rows2 aria-hidden /> : <Columns2 aria-hidden />}</IconButton>}
        {undoable && <Button size="xs" variant="ghost" className="h-7 text-muted-foreground hover:text-foreground max-sm:min-h-11 max-sm:max-w-32 max-sm:text-left max-sm:leading-tight max-sm:whitespace-normal" onClick={onUndo}><Undo2 aria-hidden />{t.undoFile}</Button>}
      </div>
      {!diff && !error && <Skeleton label={t.loading} rows={10} />}
      {error && (
        <div role="alert" className="flex flex-col items-start gap-2 p-4 text-sm">
          <p className="text-tone-danger-fg">{error}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>{t.retry}</Button>
        </div>
      )}
      {diff?.binary && <p className="p-4 text-sm text-muted-foreground">{t.binary}</p>}
      {diff?.tooLarge && <p className="p-4 text-sm text-muted-foreground">{t.tooLarge}</p>}
      <div ref={host} hidden={!diff || diff.binary || diff.tooLarge} className="min-h-0 flex-1" />
    </div>
  );
}
