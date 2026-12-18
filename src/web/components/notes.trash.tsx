import { Undo2 } from "lucide-react";
import type { NoteMeta } from "../../notes/notes.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { ago, stamp, titleOf } from "@/lib/notes.view.ts";

/** Deleted notes: Restore brings one back to the list. */
export function NotesTrash({ items, now, busy, onRestore }: { items: readonly NoteMeta[]; now: number; busy: boolean; onRestore: (id: string) => void }) {
  if (items.length === 0) return <p className="px-1 py-6 text-center text-sm text-muted-foreground">The trash is empty.</p>;
  return (
    <ul aria-label="Deleted notes" className="flex flex-col gap-1">
      {items.map((n) => (
        <li key={n.id} className="flex items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-ui font-medium">{titleOf(n)}</span>
            <time dateTime={n.updated} title={stamp(n.updated)} className="text-meta text-muted-foreground">Last changed {ago(n.updated, now)}</time>
          </span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onRestore(n.id)}><Undo2 aria-hidden />Restore</Button>
        </li>
      ))}
    </ul>
  );
}
