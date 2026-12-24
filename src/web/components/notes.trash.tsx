import { Undo2 } from "lucide-react";
import type { NoteMeta } from "../../notes/notes.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { ago, stamp, titleOf } from "@/lib/notes.view.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { empty: "The trash is empty.", list: "Deleted notes", changed: (when: string) => `Last changed ${when}`, restore: "Restore" },
  { empty: "Sampah kosong.", list: "Catatan terhapus", changed: (when) => `Terakhir diubah: ${when}`, restore: "Pulihkan" },
);

/** Deleted notes: Restore brings one back to the list. */
export function NotesTrash({ items, now, busy, onRestore }: { items: readonly NoteMeta[]; now: number; busy: boolean; onRestore: (id: string) => void }) {
  const t = SAY();
  if (items.length === 0) return <p className="px-1 py-6 text-center text-sm text-muted-foreground">{t.empty}</p>;
  return (
    <ul aria-label={t.list}className="flex flex-col gap-1">
      {items.map((n) => (
        <li key={n.id} className="flex items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2">
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-ui font-medium">{titleOf(n)}</span>
            <time dateTime={n.updated} title={stamp(n.updated)} className="text-meta text-muted-foreground">{t.changed(ago(n.updated, now))}</time>
          </span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onRestore(n.id)}><Undo2 aria-hidden />{t.restore}</Button>
        </li>
      ))}
    </ul>
  );
}
