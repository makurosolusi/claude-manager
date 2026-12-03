import { useEffect, useRef, useState } from "react";
import { ArrowLeft, LoaderCircle, Undo2 } from "lucide-react";
import type { ChangeDiff, ChangeEntry } from "../../host/shadow.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { getDiff } from "@/lib/workspace.changes.ts";
import { FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { loadMonaco } from "@/lib/workspace.monaco.load.ts";

const STATUS: Record<ChangeDiff["status"], string> = { added: "New file", modified: "Edited", deleted: "Deleted" };

/** Before and after of one file in one entry, in the Monaco diff editor (a plain sentence for binary and very large files). */
export function DiffView({ root, entry, path, undoable, onBack, onUndo }: { root: string; entry: ChangeEntry; path: string; undoable: boolean; onBack: () => void; onUndo: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [diff, setDiff] = useState<ChangeDiff>();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    let mounted: { dispose(): void } | undefined;
    setDiff(undefined);
    setError(null);
    getDiff(root, entry.id, path).then(async (d) => {
      if (!alive) return;
      setDiff(d);
      if (d.binary || d.tooLarge) return;
      const m = await loadMonaco();
      if (alive && host.current) mounted = m.mountDiff(host.current, { before: d.before ?? "", after: d.after ?? "", path });
    }).catch((e: unknown) => {
      if (alive) setError(e instanceof FilesError && e.code === "open" ? "Claude is still working on this reply. The changes show up when it finishes." : whyFailed(e));
    });
    return () => { alive = false; mounted?.dispose(); };
  }, [root, entry.id, path, attempt]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft aria-hidden />All changes</Button>
        <h3 className="order-last min-w-0 basis-full truncate text-sm font-medium" title={path}>{path}</h3>
        {diff && <span className="text-xs text-muted-foreground">{STATUS[diff.status]}</span>}
        {undoable && <Button size="sm" variant="outline" onClick={onUndo}><Undo2 aria-hidden />Undo file</Button>}
      </div>
      {!diff && !error && <p role="status" className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><LoaderCircle aria-hidden className="size-4 animate-spin" />Loading changes…</p>}
      {error && (
        <div role="alert" className="flex flex-col items-start gap-2 p-4 text-sm">
          <p className="text-tone-danger-fg">{error}</p>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </div>
      )}
      {diff?.binary && <p className="p-4 text-sm text-muted-foreground">This is not a text file, so there is nothing to compare line by line.</p>}
      {diff?.tooLarge && <p className="p-4 text-sm text-muted-foreground">This file is too large to compare here (over 2 MB).</p>}
      <div ref={host} hidden={!diff || diff.binary || diff.tooLarge} className="min-h-0 flex-1" />
    </div>
  );
}
