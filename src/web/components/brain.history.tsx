import { Undo2 } from "lucide-react";
import type { BrainHistoryLine } from "../../brain/brain.types.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { canUndo, historyText } from "@/lib/brain.model.ts";

interface Props {
  items: readonly BrainHistoryLine[];
  readOnly: boolean;
  /** Ts of the busy undo, if any. */
  busy: string | null;
  onUndo: (ts: string) => void;
}

/** What changed and when, newest first; each undoable line has **Undo** (hidden in read-only mode). */
export function BrainHistory({ items, readOnly, busy, onUndo }: Props) {
  return (
    <section aria-labelledby="brain-history" className="rounded-lg border bg-card p-4">
      <h2 id="brain-history" className="text-sm font-semibold">History</h2>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No changes recorded yet.</p>
      ) : (
        <ul className="mt-1 flex flex-col divide-y">
          {items.map((h) => (
            <li key={h.ts} className="flex min-w-0 items-center gap-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 break-words">{historyText(h)}</span>
              <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={h.ts} /></span>
              {!readOnly && canUndo(h, items) && (
                <Button size="sm" variant="outline" disabled={busy !== null} className="max-sm:min-h-11" onClick={() => onUndo(h.ts)}>
                  <Undo2 aria-hidden /> Undo
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
